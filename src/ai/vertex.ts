import { McpError, ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import {
  GoogleGenAI,
  HarmCategory,
  HarmBlockThreshold,
  ThinkingLevel,
  type GenerateContentConfig,
} from "@google/genai";
import { config } from "../config/env.js";
import { logger } from "../utils/logger.js";
import {
  recordRequest,
  estimateCost,
  cacheKey,
  cacheGet,
  cacheSet,
  type Source,
  type TokenUsage,
} from "../utils/stats.js";

const ai = new GoogleGenAI({
  vertexai: true,
  project: config.projectId,
  location: config.location,
});

const generationConfig: GenerateContentConfig = {
  maxOutputTokens: config.maxOutputTokens,
  temperature: config.temperature,
  topP: config.topP,
  thinkingConfig: {
    thinkingLevel: ThinkingLevel.HIGH,
  },
  safetySettings: [
    { category: HarmCategory.HARM_CATEGORY_HATE_SPEECH, threshold: HarmBlockThreshold.OFF },
    { category: HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT, threshold: HarmBlockThreshold.OFF },
    { category: HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT, threshold: HarmBlockThreshold.OFF },
    { category: HarmCategory.HARM_CATEGORY_HARASSMENT, threshold: HarmBlockThreshold.OFF },
  ],
  tools: [{ googleSearch: {} }],
  systemInstruction: {
    parts: [{ text: config.systemInstruction }],
  },
};

export interface SearchOptions {
  query: string;
  site_filter?: string;
  time_range?: string;
}

export interface SearchResult {
  answer: string;
  sources: Source[];
  searchQueries: string[];
  tokens?: TokenUsage;
  costUsd: number;
  cached: boolean;
}

const MAX_RECORDED_QUERY = 1000;
const MAX_ANSWER_PREVIEW = 4000;

/** Format a result for the MCP client: answer text plus a reliable source list built from grounding metadata. */
export function formatResult(result: SearchResult) {
  let text = result.answer;
  if (result.sources.length) {
    text += "\n\n---\n**Sources:**\n";
    text += result.sources.map((s, i) => `${i + 1}. [${s.title}](${s.uri})`).join("\n");
  }
  return { content: [{ type: "text" as const, text }] };
}

function addSources(chunks: any[] | undefined, into: Map<string, Source>) {
  for (const c of chunks ?? []) {
    const web = c?.web;
    if (web?.uri && !into.has(web.uri)) {
      into.set(web.uri, { title: web.title || web.domain || web.uri, uri: web.uri, domain: web.domain });
    }
  }
}

export async function performSearch(options: SearchOptions, requestId: string): Promise<SearchResult> {
  const startTime = Date.now();
  const base = {
    id: requestId,
    time: new Date().toISOString(),
    query: options.query.slice(0, MAX_RECORDED_QUERY),
    siteFilter: options.site_filter,
    timeRange: options.time_range,
  };

  const key = cacheKey(options.query, options.site_filter, options.time_range);
  const hit = cacheGet<SearchResult>(key);
  if (hit) {
    logger.info(`[${requestId}] Cache hit: ${options.query}`);
    recordRequest({
      ...base,
      status: "cached",
      durationMs: Date.now() - startTime,
      retries: 0,
      sources: hit.sources,
      searchQueries: hit.searchQueries,
      answerPreview: hit.answer.slice(0, MAX_ANSWER_PREVIEW),
    });
    return { ...hit, cached: true, costUsd: 0 };
  }

  let finalQuery = options.query;
  if (options.site_filter) {
    finalQuery += ` site:${options.site_filter}`;
  }
  if (options.time_range) {
    finalQuery += ` (Important instruction: Only use information from the ${options.time_range})`;
  }

  logger.info(`[${requestId}] Request: ${finalQuery}`);

  let attempt = 0;
  const maxRetries = config.maxRetries;

  while (true) {
    try {
      if (attempt > 0) {
        const delay = Math.pow(2, attempt) * 1000;
        logger.info(`[${requestId}] Retry attempt ${attempt}/${maxRetries} after ${delay}ms`);
        await new Promise((resolve) => setTimeout(resolve, delay));
      }

      // Stateless single-turn call per attempt: no history leaks between queries or retries,
      // and a hung request is aborted after REQUEST_TIMEOUT_MS instead of blocking forever.
      const response = await ai.models.generateContentStream({
        model: config.model,
        contents: [{ role: "user", parts: [{ text: finalQuery }] }],
        config: { ...generationConfig, abortSignal: AbortSignal.timeout(config.requestTimeoutMs) },
      });

      let fullText = "";
      let usage: any;
      let finishReason: string | undefined;
      const sources = new Map<string, Source>();
      const searchQueries = new Set<string>();
      for await (const chunk of response) {
        if (chunk.text) fullText += chunk.text;
        // Usage metadata is cumulative; the last chunk carrying it holds the totals
        if (chunk.usageMetadata) usage = chunk.usageMetadata;
        const cand = chunk.candidates?.[0];
        if (cand?.finishReason) finishReason = String(cand.finishReason);
        const gm = cand?.groundingMetadata;
        if (gm) {
          addSources(gm.groundingChunks, sources);
          for (const q of gm.webSearchQueries ?? []) searchQueries.add(q);
        }
      }

      const tokens: TokenUsage | undefined = usage && {
        prompt: usage.promptTokenCount ?? 0,
        output: usage.candidatesTokenCount ?? 0,
        thoughts: usage.thoughtsTokenCount ?? 0,
        toolUse: usage.toolUsePromptTokenCount ?? 0,
        total: usage.totalTokenCount ?? 0,
      };
      const costUsd = estimateCost(tokens, searchQueries.size > 0);
      const duration = Date.now() - startTime;
      const tokenLog = tokens
        ? ` tokens in=${tokens.prompt} out=${tokens.output} think=${tokens.thoughts} tool=${tokens.toolUse} total=${tokens.total} ~$${costUsd.toFixed(4)}`
        : "";

      const result: SearchResult = {
        answer: fullText,
        sources: [...sources.values()],
        searchQueries: [...searchQueries],
        tokens,
        costUsd,
        cached: false,
      };
      const record = {
        ...base,
        durationMs: duration,
        retries: attempt,
        tokens,
        costUsd,
        sources: result.sources,
        searchQueries: result.searchQueries,
      };

      if (!fullText) {
        const blocked = ["SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST", "SPII"].includes(finishReason ?? "");
        logger.warn(`[${requestId}] Empty response from model (finishReason=${finishReason ?? "none"})${tokenLog}`);
        recordRequest({
          ...record,
          status: blocked ? "blocked" : "empty",
          error: finishReason ? `finishReason: ${finishReason}` : undefined,
        });
        return {
          ...result,
          answer: blocked
            ? "The query was blocked by Vertex AI safety filters. Try rephrasing."
            : "The model returned an empty response. Try rephrasing your query.",
          sources: [],
        };
      }

      logger.info(`[${requestId}] Success (${duration}ms, ${result.sources.length} sources)${tokenLog}`);
      recordRequest({ ...record, status: "success", answerPreview: fullText.slice(0, MAX_ANSWER_PREVIEW) });
      cacheSet(key, result);
      return result;
    } catch (error: any) {
      const retryableStatuses = [429, 500, 502, 503, 504];
      const isTimeout = error?.name === "TimeoutError" || error?.name === "AbortError";
      const isRetryable =
        isTimeout ||
        retryableStatuses.includes(error?.status) ||
        /\b(429|500|502|503|504)\b/.test(String(error?.message ?? ""));

      if (isRetryable && attempt < maxRetries) {
        attempt++;
        logger.warn(`[${requestId}] Retryable error: ${error.message} (status: ${error.status})`);
        continue;
      }

      const duration = Date.now() - startTime;
      const message = error instanceof Error ? error.message : String(error);
      const stack = error instanceof Error ? error.stack : undefined;

      logger.error(`[${requestId}] Critical Error (${duration}ms): ${message}`, stack);
      const blocked = message.includes("SAFETY") || message.includes("blocked");
      recordRequest({
        ...base,
        status: blocked ? "blocked" : "error",
        durationMs: duration,
        retries: attempt,
        error: message.slice(0, 2000),
      });

      if (blocked) {
        throw new McpError(
          ErrorCode.InvalidRequest,
          "Query rejected by Vertex AI safety filters: Please try rephrasing."
        );
      }

      const prefix = isRetryable
        ? `Max retries (${maxRetries}) exceeded communicating with Vertex AI. Last error: `
        : "Vertex AI query failed: ";
      throw new McpError(ErrorCode.InternalError, prefix + message);
    }
  }
}
