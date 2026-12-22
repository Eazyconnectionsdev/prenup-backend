import { BadRequestException } from '@nestjs/common';

/**
 * Limits on what one questionnaire step may contain. The forms' own answers
 * are a few KB and at most three levels deep, so these leave plenty of room
 * while refusing blobs and deeply nested data the forms never send.
 *
 * This checks the shape only. Which fields each form has is not checked here
 * (except where a step has its own DTO, as matrimonial-agreement does).
 */
export const QUESTIONNAIRE_LIMITS = {
  /** The whole step as JSON. Requests over 100 KB are refused before this anyway. */
  maxBytes: 100 * 1024,
  maxDepth: 8,
  maxKeys: 2000,
  maxArrayLength: 200,
  maxStringLength: 20000,
};

// Keys MongoDB or JavaScript give a meaning to.
const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function refuse(reason: string): never {
  throw new BadRequestException(`These answers cannot be saved: ${reason}.`);
}

/** Throws a 400 unless `data` is a plain set of answers within the limits. */
export function assertQuestionnaireShape(data: unknown): void {
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    refuse('expected a set of answers');
  }

  const limits = QUESTIONNAIRE_LIMITS;
  let keys = 0;

  const walk = (value: unknown, depth: number): void => {
    if (value === null || value === undefined) return;
    switch (typeof value) {
      case 'string':
        if (value.length > limits.maxStringLength) refuse('an answer is too long');
        return;
      case 'number':
        if (!Number.isFinite(value)) refuse('a number is not valid');
        return;
      case 'boolean':
        return;
      case 'object':
        break;
      default:
        refuse('an answer has an unsupported type');
    }

    if (depth >= limits.maxDepth) refuse('the answers are nested too deeply');

    if (Array.isArray(value)) {
      if (value.length > limits.maxArrayLength) refuse('a list has too many entries');
      for (const item of value) walk(item, depth + 1);
      return;
    }

    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      keys += 1;
      if (keys > limits.maxKeys) refuse('there are too many answers');
      if (!key || key.startsWith('$') || key.includes('.') || RESERVED_KEYS.has(key)) {
        refuse(`"${key.slice(0, 40)}" is not a valid field name`);
      }
      walk(item, depth + 1);
    }
  };

  walk(data, 0);

  if (Buffer.byteLength(JSON.stringify(data), 'utf8') > limits.maxBytes) {
    refuse('they are larger than 100 KB');
  }
}
