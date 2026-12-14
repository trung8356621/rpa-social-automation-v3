'use strict';

/**
 * ACP session config helpers (model + thought/reasoning level).
 * Options come from the Provider (`session/new|resume` → `configOptions`); Desktop never hardcodes a model list.
 */

const MODEL_CATS = new Set(['model']);
const THOUGHT_CATS = new Set(['thought_level']);
const MODEL_IDS = /^(model|models)$/i;
const THOUGHT_IDS = /^(thought[_-]?level|reasoning[_-]?effort|reasoning|effort|thinking)$/i;

function asArray(v) {
  return Array.isArray(v) ? v : [];
}

/** Flattens select values; ACP may return a flat list or grouped options. */
function flattenSelectOptions(options) {
  const out = [];
  for (const item of asArray(options)) {
    if (!item || typeof item !== 'object') continue;
    if (Array.isArray(item.options)) {
      for (const nested of item.options) {
        if (nested && typeof nested.value === 'string') {
          out.push({
            value: nested.value,
            name: String(nested.name || nested.value),
            description: nested.description || null,
            group: item.name || item.group || null,
          });
        }
      }
      continue;
    }
    if (typeof item.value === 'string') {
      out.push({
        value: item.value,
        name: String(item.name || item.value),
        description: item.description || null,
        group: null,
      });
    }
  }
  return out;
}

function normalizeOption(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id || raw.configId || '').trim();
  if (!id) return null;
  const type = raw.type === 'boolean' ? 'boolean' : 'select';
  const category = typeof raw.category === 'string' ? raw.category : null;
  const base = {
    id,
    name: String(raw.name || id),
    description: raw.description || null,
    category,
    type,
  };
  if (type === 'boolean') {
    return { ...base, currentValue: raw.currentValue === true, options: [] };
  }
  return {
    ...base,
    currentValue: raw.currentValue == null ? null : String(raw.currentValue),
    options: flattenSelectOptions(raw.options),
  };
}

function normalizeConfigOptions(configOptions) {
  return asArray(configOptions).map(normalizeOption).filter(Boolean);
}

function findOption(options, { categories, idPattern }) {
  const list = asArray(options);
  const byCat = list.find((o) => o.type === 'select' && o.category && categories.has(o.category));
  if (byCat) return byCat;
  return list.find((o) => o.type === 'select' && idPattern.test(o.id)) || null;
}

/** Prefer category `model` / `thought_level`; fall back to known option ids (Codex reasoning_effort, etc.). */
function pickModelThought(configOptions) {
  const options = normalizeConfigOptions(configOptions);
  const model = findOption(options, { categories: MODEL_CATS, idPattern: MODEL_IDS });
  const thought = findOption(options, { categories: THOUGHT_CATS, idPattern: THOUGHT_IDS });
  return { options, model, thought };
}

module.exports = { pickModelThought };
