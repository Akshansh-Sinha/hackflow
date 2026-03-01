import OpenAI from 'openai';
import { getSetting } from './database.js';
import fetch from 'node-fetch';

let client = null;

function getClient() {
  if (!client) {
    const apiKey = process.env.OPENAI_API_KEY || getSetting('openai_api_key');
    if (!apiKey) {
      throw new Error('OPENAI_API_KEY not configured. Set it via environment variable or settings API.');
    }
    client = new OpenAI({ apiKey });
  }
  return client;
}

// determine whether to use HuggingFace or OpenAI for LLM calls
function useHuggingFace() {
  return !!(process.env.HF_API_KEY || getSetting('hf_api_key'));
}

export function resetClient() {
  client = null;
}

export async function llmCall(systemPrompt, userPrompt, options = {}) {
  const temperature = options.temperature ?? 0.2;
  const timeoutMs = options.timeout || parseInt(getSetting('llm_timeout') || '30000', 10);

  // decide which API to call
  if (useHuggingFace()) {
    const apiKey = process.env.HF_API_KEY || getSetting('hf_api_key');
    // prefer user override, then setting; qwen-1-small provides good quality within HF free tier
    const model = options.model || getSetting('hf_model') || 'qwen-1-small';
    // HuggingFace inference expects text only
    const prompt = `${systemPrompt}\n\n${userPrompt}`;
    const payload = {
      inputs: prompt,
      parameters: {
        max_new_tokens: options.maxTokens || 1600,
        temperature,
      },
    };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let resp;
    try {
      resp = await fetch(`https://api-inference.huggingface.co/models/${model}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
    } catch (err) {
      throw new Error(`HuggingFace request failed: ${err.message}`);
    } finally {
      clearTimeout(timer);
    }

    const data = await resp.json();
    if (!resp.ok) {
      throw new Error(`HuggingFace API error: ${JSON.stringify(data)}`);
    }
    // some models return array of objects
    if (Array.isArray(data)) {
      return data[0]?.generated_text || '';
    }
    return data.generated_text || '';
  }

  // default to OpenAI
  const model = options.model || getSetting('openai_model') || 'gpt-4o';

  const messages = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userPrompt },
  ];

  // wrap the LLM request in a timeout promise so the pipeline can't hang indefinitely
  const requestPromise = getClient().chat.completions.create({
    model,
    messages,
    temperature,
    max_tokens: options.maxTokens || 16000,
    response_format: options.json ? { type: 'json_object' } : undefined,
  });

  let response;
  try {
    response = await Promise.race([
      requestPromise,
      new Promise((_, reject) => setTimeout(() => reject(new Error('LLM call timed out')), timeoutMs)),
    ]);
  } catch (err) {
    // ensure any underlying request is not left hanging
    throw err;
  }

  const content = response.choices[0]?.message?.content || '';
  return content;
}

export async function llmJsonCall(systemPrompt, userPrompt, options = {}) {
  const raw = await llmCall(systemPrompt, userPrompt, { ...options, json: true });
  try {
    return JSON.parse(raw);
  } catch {
    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      return JSON.parse(jsonMatch[0]);
    }
    throw new Error(`Failed to parse LLM JSON response: ${raw.substring(0, 200)}`);
  }
}