// opencode-go-auth — OpenCode Go provider plugin for magpie (and OpenCode 1.x)
//
// Sign in with an OpenCode Go API key (oc_…): its models become selectable in
// magpie, every request carries the x-opencode-session header OpenCode Go asks
// for, and magpie shows the 5-hour / weekly / monthly usage windows.
//
// Exported in OpenCode's v1 plugin shape: export default { id, server }.

import { createHash } from "node:crypto"

const PROVIDER = "opencode-go"
const BASE_URL = "https://opencode.ai/inference/go/openai/v1"
const USAGE_URL = "https://opencode.ai/inference/go/v1/usage"
const KEYS_URL = "https://opencode.ai/console/go"
const VERSION = "0.1.0"
const UA = `opencode-go-auth/${VERSION}`

// Shown before anyone signs in; the live /models list replaces them once signed in.
const FALLBACK_MODELS = {
  "deepseek-v4.1-flash": {
    name: "DeepSeek V4.1 Flash",
    limit: { context: 1000000, output: 384000 },
    capabilities: { reasoning: true, toolcall: true, attachment: true, input: { text: true, image: true } },
    cost: { input: 0.15, output: 0.6, cache: { read: 0.003, write: 0 } },
    variants: { low: {}, high: {}, max: {} },
  },
  "deepseek-v4-pro": {
    name: "DeepSeek V4 Pro",
    limit: { context: 1000000, output: 384000 },
    capabilities: { reasoning: true, toolcall: true, attachment: false, input: { text: true, image: false } },
    cost: { input: 0.66, output: 1.98, cache: { read: 0.022, write: 0 } },
    variants: { high: {}, max: {} },
  },
  "glm-5.3": {
    name: "GLM-5.3",
    limit: { context: 1000000, output: 131072 },
    capabilities: { reasoning: true, toolcall: true, attachment: false, input: { text: true, image: false } },
    cost: { input: 1.4, output: 4.4, cache: { read: 0, write: 0 } },
    variants: { low: {}, high: {}, max: {} },
  },
  "kimi-k3": {
    name: "Kimi K3",
    limit: { context: 1048576, output: 1048576 },
    capabilities: { reasoning: true, toolcall: true, attachment: true, input: { text: true, image: true } },
    cost: { input: 3, output: 15, cache: { read: 0, write: 0 } },
    variants: { max: {} },
  },
  "claude-haiku-5-5": {
    name: "Claude Haiku 5.5",
    limit: { context: 1000000, output: 128000 },
    capabilities: { reasoning: true, toolcall: true, attachment: true, input: { text: true, image: true } },
    cost: { input: 0.1, output: 0.5, cache: { read: 0, write: 0 } },
    variants: { low: {}, medium: {}, high: {}, xhigh: {}, max: {} },
  },
  "gpt-6-luna": {
    name: "GPT-6 Luna",
    limit: { context: 1050000, output: 128000 },
    capabilities: { reasoning: true, toolcall: true, attachment: true, input: { text: true, image: true } },
    cost: { input: 0.1, output: 0.5, cache: { read: 0, write: 0 } },
    variants: { low: {}, medium: {}, high: {}, xhigh: {}, max: {} },
  },
}

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0)

function sessionFor(sessionID) {
  const sid = String(sessionID ?? "opencode-go-auth")
  return "ses_" + createHash("sha256").update(sid).digest("hex").slice(0, 24)
}

// Turn one entry of OpenCode Go's /models list into an OpenCode/magpie model.
// Returns null for models that are not chat models (decision / embedding).
function modelFromVendor(m, base) {
  const type = m?.type ?? "chat"
  if (type !== "chat") return null
  const caps = m.capabilities ?? {}
  const inputs = Array.isArray(m.modalities?.input) ? m.modalities.input : ["text"]
  const image = inputs.some((t) => String(t).startsWith("image/"))
  const text = inputs.includes("text") || inputs.length === 0
  const efforts = (caps.reasoning?.effort ?? []).filter((e) => e && e !== "none")
  const price = m.cost?.text ?? {}
  const model = {
    ...(base ?? {}),
    id: m.id,
    name: m.name || m.id,
    status: "active",
    limit: {
      context: num(m.limit?.context) || 128000,
      output: num(m.limit?.output) || 32000,
    },
    capabilities: {
      reasoning: !!caps.reasoning?.supported,
      toolcall: !!caps.tools?.supported,
      attachment: image,
      input: { text, image },
    },
    cost: {
      input: num(price.input?.price),
      output: num(price.output?.price),
      cache: { read: num(price.input?.cache?.read), write: 0 },
    },
    api: { ...(base?.api ?? {}), id: m.id, url: BASE_URL, npm: "@ai-sdk/openai-compatible" },
  }
  if (m.release_date) model.release_date = m.release_date
  if (efforts.length) model.variants = Object.fromEntries(efforts.map((e) => [e, {}]))
  else delete model.variants
  return model
}

function usageWindows(u) {
  const windows = []
  const add = (name, w, span) => {
    if (!w || typeof w !== "object") return
    const win = { name }
    if (Number.isFinite(Number(w.percent))) win.used = Number(w.percent)
    if (w.resetsAt) win.resetsAt = w.resetsAt
    if (span) win.span = span
    windows.push(win)
  }
  add("5 hours", u?.rolling, 5 * 3600)
  add("Weekly", u?.weekly, 7 * 24 * 3600)
  add("Monthly", u?.monthly)
  return windows
}

const OpenCodeGoAuth = async () => ({
  config: async (cfg) => {
    cfg.provider ??= {}
    cfg.provider[PROVIDER] ??= {
      name: "OpenCode Go",
      npm: "@ai-sdk/openai-compatible",
      api: BASE_URL,
      models: FALLBACK_MODELS,
    }
  },

  auth: {
    provider: PROVIDER,
    methods: [{ type: "api", label: "OpenCode Go API key", placeholder: "oc_…" }],
    keysUrl: KEYS_URL,

    async loader(getAuth) {
      const auth = await getAuth()
      if (auth?.type !== "api" || !auth.key) return {}
      return {
        baseURL: BASE_URL,
        async fetch(input, init) {
          const headers = new Headers(init?.headers)
          headers.set("authorization", `Bearer ${auth.key}`)
          headers.set("user-agent", UA)
          if (!headers.has("x-opencode-session")) headers.set("x-opencode-session", sessionFor())
          return fetch(input, { ...init, headers })
        },
      }
    },

    // magpie's own hook: what is left of the Go plan this window
    async usage(getAuth) {
      const auth = await getAuth()
      if (auth?.type !== "api" || !auth.key) return
      try {
        const res = await fetch(USAGE_URL, {
          headers: { authorization: `Bearer ${auth.key}`, "user-agent": UA },
        })
        if (!res.ok) return { error: `OpenCode Go answered ${res.status}` }
        const body = await res.json()
        const windows = usageWindows(body?.usage)
        return windows.length ? { windows } : { error: "OpenCode Go returned no usage windows" }
      } catch (e) {
        return { error: e?.message ? String(e.message) : String(e) }
      }
    },
  },

  provider: {
    id: PROVIDER,
    async models(provider, { auth } = {}) {
      const fallback = provider?.models ?? FALLBACK_MODELS
      if (auth?.type !== "api" || !auth.key) return fallback
      let data
      try {
        const res = await fetch(`${BASE_URL}/models`, {
          headers: { authorization: `Bearer ${auth.key}`, "user-agent": UA },
        })
        if (!res.ok) return fallback
        data = (await res.json())?.data
      } catch {
        return fallback
      }
      if (!Array.isArray(data) || data.length === 0) return fallback
      const base = Object.values(fallback)[0] ?? {}
      const out = {}
      for (const m of data) {
        const model = modelFromVendor(m, base)
        if (model) out[model.id] = model
      }
      return Object.keys(out).length ? out : fallback
    },
  },

  "chat.headers": async (input, output) => {
    if (input?.model?.providerID !== PROVIDER) return
    output.headers["x-opencode-session"] = sessionFor(input?.sessionID)
  },
})

export const _internal = { modelFromVendor, usageWindows, sessionFor, FALLBACK_MODELS, PROVIDER, BASE_URL, USAGE_URL }

export default { id: "opencode-go-auth", server: OpenCodeGoAuth }
