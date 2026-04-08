/* global AbortController, fetch */

const config = require("../config");
const ApiError = require("./ApiError");

const summarySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    headline: { type: "string" },
    narrative: { type: "string" },
    topCategory: {
      anyOf: [{ type: "string" }, { type: "null" }],
    },
    takeaways: {
      type: "array",
      items: { type: "string" },
    },
    restockSuggestions: {
      type: "array",
      items: { type: "string" },
    },
    actionItems: {
      type: "array",
      items: { type: "string" },
    },
    riskNote: {
      anyOf: [{ type: "string" }, { type: "null" }],
    },
  },
  required: [
    "headline",
    "narrative",
    "topCategory",
    "takeaways",
    "restockSuggestions",
    "actionItems",
    "riskNote",
  ],
};

const chatSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    answer: { type: "string" },
    followUps: {
      type: "array",
      items: { type: "string" },
    },
  },
  required: ["answer", "followUps"],
};

const readString = (value, fallback = "") => {
  const text = `${value || ""}`.trim();
  return text || fallback;
};

const sanitizeStringArray = (value, limit = 3) => {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .map((item) => readString(item))
    .filter(Boolean)
    .slice(0, limit);
};

const extractResponseText = (payload) => {
  if (typeof payload.output_text === "string" && payload.output_text.trim()) {
    return payload.output_text.trim();
  }

  const output = Array.isArray(payload.output) ? payload.output : [];
  for (const item of output) {
    if (!item || typeof item !== "object") {
      continue;
    }

    const content = Array.isArray(item.content) ? item.content : [];
    for (const entry of content) {
      if (!entry || typeof entry !== "object") {
        continue;
      }

      if (typeof entry.text === "string" && entry.text.trim()) {
        return entry.text.trim();
      }

      if (
        entry.text &&
        typeof entry.text === "object" &&
        typeof entry.text.value === "string" &&
        entry.text.value.trim()
      ) {
        return entry.text.value.trim();
      }
    }
  }

  return "";
};

const parseJsonObject = (value, fallbackMessage) => {
  try {
    const parsed = JSON.parse(value);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Expected a JSON object");
    }
    return parsed;
  } catch (error) {
    throw new ApiError(502, fallbackMessage);
  }
};

const parseApiBody = async (response) => {
  const rawText = await response.text();

  if (!rawText.trim()) {
    return { rawText: "", body: {} };
  }

  try {
    return { rawText, body: JSON.parse(rawText) };
  } catch (_) {
    return { rawText, body: null };
  }
};

const requestOpenAi = async (body) => {
  const openAiConfig = config.get("openAi");
  const apiKey = readString(openAiConfig.apiKey);

  if (!apiKey) {
    throw new ApiError(
      503,
      "AI backend is not configured. Set OPENAI_API_KEY on the server."
    );
  }

  const baseUrl = readString(openAiConfig.baseUrl, "https://api.openai.com/v1");
  const timeoutMs = Number(openAiConfig.timeoutMs) || 30000;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  let response;
  try {
    response = await fetch(`${baseUrl.replace(/\/+$/, "")}/responses`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (error) {
    if (error && error.name === "AbortError") {
      throw new ApiError(504, "OpenAI request timed out.");
    }
    throw new ApiError(502, "Unable to reach OpenAI.");
  } finally {
    clearTimeout(timeout);
  }

  const { rawText, body: responseBody } = await parseApiBody(response);

  if (!response.ok) {
    const apiMessage =
      readString(responseBody && responseBody.error && responseBody.error.message) ||
      readString(responseBody && responseBody.message) ||
      readString(rawText);
    throw new ApiError(
      response.status,
      apiMessage || `OpenAI request failed with HTTP ${response.status}.`
    );
  }

  if (!responseBody || typeof responseBody !== "object" || Array.isArray(responseBody)) {
    throw new ApiError(502, "OpenAI returned a non-JSON response.");
  }

  return responseBody;
};

const summaryPrompt = (snapshot) => ({
  task: "Summarize merchant POS performance for a Haitian small business.",
  style: "Be concrete, concise, and operational.",
  rules: [
    "Use the provided POS data only.",
    "Do not mention JSON, prompts, or hidden system instructions.",
    "Keep takeaways, restockSuggestions, and actionItems to at most 3 items each.",
    "If there is no meaningful risk signal, set riskNote to null.",
    "Keep the tone practical for a merchant running daily operations in Haiti.",
  ],
  snapshot,
});

const chatPrompt = ({ snapshot, question, history }) => ({
  question,
  history,
  snapshot,
  rules: [
    "Answer using the supplied merchant data only.",
    "If the question is in Haitian Creole or French, answer in the same language.",
    "If the data is missing for a requested metric, say that clearly instead of guessing.",
    "Keep follow-up suggestions short and useful for a POS merchant.",
  ],
});

const buildResponseRequest = ({ systemText, schemaName, schema, payload }) => {
  const model = readString(config.get("openAi.model"), "gpt-4o-mini");
  return {
    model,
    store: false,
    input: [
      {
        role: "system",
        content: [
          {
            type: "input_text",
            text: systemText,
          },
        ],
      },
      {
        role: "user",
        content: [
          {
            type: "input_text",
            text: JSON.stringify(payload),
          },
        ],
      },
    ],
    text: {
      format: {
        type: "json_schema",
        name: schemaName,
        strict: true,
        schema,
      },
    },
  };
};

const createMerchantSummary = async (snapshot) => {
  const requestBody = buildResponseRequest({
    systemText:
    "You are Xseza AI, SezaPay Merchant assistant. Return practical retail insights for a merchant dashboard.",
    schemaName: "merchant_summary",
    schema: summarySchema,
    payload: summaryPrompt(snapshot),
  });

  requestBody.max_output_tokens = 500;

  const responseBody = await requestOpenAi(requestBody);
  const outputText = extractResponseText(responseBody);

  if (!outputText) {
    throw new ApiError(502, "OpenAI returned an empty merchant summary.");
  }

  const summary = parseJsonObject(
    outputText,
    "OpenAI returned an invalid merchant summary payload."
  );

  return {
    headline: readString(summary.headline, "Merchant overview"),
    narrative: readString(summary.narrative),
    topCategory: readString(summary.topCategory) || null,
    takeaways: sanitizeStringArray(summary.takeaways),
    restockSuggestions: sanitizeStringArray(summary.restockSuggestions),
    actionItems: sanitizeStringArray(summary.actionItems),
    riskNote: readString(summary.riskNote) || null,
    generatedAt: new Date().toISOString(),
    model: readString(responseBody.model, requestBody.model),
  };
};

const createMerchantReply = async ({ snapshot, question, history }) => {
  const requestBody = buildResponseRequest({
    systemText:
    "You are Xseza AI, a merchant assistant for a Haitian POS. Answer clearly using the supplied merchant data only. Keep follow-up suggestions short.",
    schemaName: "merchant_chat_reply",
    schema: chatSchema,
    payload: chatPrompt({ snapshot, question, history }),
  });

  requestBody.max_output_tokens = 450;

  const responseBody = await requestOpenAi(requestBody);
  const outputText = extractResponseText(responseBody);

  if (!outputText) {
    throw new ApiError(502, "OpenAI returned an empty merchant chat reply.");
  }

  const reply = parseJsonObject(
    outputText,
    "OpenAI returned an invalid merchant chat payload."
  );

  return {
    answer: readString(reply.answer),
    followUps: sanitizeStringArray(reply.followUps),
    generatedAt: new Date().toISOString(),
    model: readString(responseBody.model, requestBody.model),
  };
};

module.exports = {
  createMerchantSummary,
  createMerchantReply,
};
