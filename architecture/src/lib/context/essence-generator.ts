import { createHash } from 'crypto';
import type { LlmClient } from '../core/llm.js';

export interface Essence {
  summary: string;
  keyPoints: string[];
  context: string;
  actions: string[];
  sourceHash: string;
  compressedSize: number;
  trustLevel: 'draft' | 'verified' | 'canonical';
}

export class EssenceGenerator {
  private llm: LlmClient;
  private maxOutputTokens: number = 500;

  constructor(llm: LlmClient) {
    this.llm = llm;
  }

  // Generate essence dari input besar
  async generate(input: string, role: 'light' | 'planner' = 'light'): Promise<Essence> {
    const prompt = this.buildPrompt(input);

    const response = await this.llm.chat(
      prompt,
      `You are a compression engine. Your task is to compress large input into a dense essence.

Rules:
- Keep only actionable and relevant information
- Remove boilerplate, fluff, and redundancy
- Preserve: key facts, numbers, decisions, errors, requirements
- Output: JSON with {summary, keyPoints[], context, actions[]}
- Max output: 500 tokens
- Be concise. No preamble. No explanation.`,
      role
    );

    // Parse response
    const essence = this.parseResponse(response || '');

    return {
      ...essence,
      sourceHash: this.hashInput(input),
      compressedSize: (response || '').length,
      trustLevel: 'draft'
    };
  }

  private buildPrompt(input: string): string {
    return `Compress the following input into a dense essence.

Input (${input.length} chars):
${input.slice(0, 10000)}... [truncated for prompt]

Output format:
{
  "summary": "1-2 sentence core problem/goal",
  "keyPoints": ["3-5 bullet points of key facts"],
  "context": "Relevant context for next stage",
  "actions": ["Required actions"]
}`;
  }

  private parseResponse(content: string): Omit<Essence, 'sourceHash' | 'compressedSize' | 'trustLevel'> {
    try {
      // Try to extract JSON from markdown code blocks
      const jsonMatch = content.match(/```(?:json)?\s*\n?([\s\S]*?)\n?```/);
      const jsonStr = jsonMatch ? jsonMatch[1].trim() : content.trim();
      return JSON.parse(jsonStr);
    } catch {
      // Fallback: extract key info manually
      const lines = content.split('\n').filter(Boolean);
      return {
        summary: lines[0]?.slice(0, 200) || 'No summary available',
        keyPoints: lines.filter(l => l.trim().startsWith('-')).slice(0, 5),
        context: content,
        actions: []
      };
    }
  }

  private hashInput(input: string): string {
    return createHash('md5').update(input).digest('hex');
  }
}
