import { generateObject } from 'ai';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import { createAnthropic } from '@ai-sdk/anthropic';
import { z } from 'zod';
import type { BoardObject } from '@mirro/shared';

export const ClusterOutputSchema = z.object({
  clusters: z.array(
    z.object({
      themeLabel: z.string(),
      color: z.string(),
      noteIds: z.array(z.string()),
    }),
  ),
});

export const DiagramOutputSchema = z.object({
  title: z.string(),
  nodes: z.array(
    z.object({
      id: z.string(),
      type: z.enum(['rect', 'ellipse']),
      label: z.string(),
      tier: z.string().optional(),
      color: z.string().optional(),
    }),
  ),
  edges: z.array(
    z.object({
      from: z.string(),
      to: z.string(),
      label: z.string().optional(),
    }),
  ),
});

export const SummaryOutputSchema = z.object({
  executiveSummary: z.string(),
  keyThemes: z.array(z.string()),
  decisions: z.array(z.string()),
  actionItems: z.array(
    z.object({
      owner: z.string().optional(),
      task: z.string(),
      priority: z.enum(['high', 'medium', 'low']),
    }),
  ),
});

export const CritiqueOutputSchema = z.object({
  critiques: z.array(
    z.object({
      targetObjectId: z.string(),
      severity: z.enum(['high', 'medium', 'low']),
      category: z.string(),
      critique: z.string(),
      suggestion: z.string(),
    }),
  ),
});

export type ClusterOutput = z.infer<typeof ClusterOutputSchema>;
export type DiagramOutput = z.infer<typeof DiagramOutputSchema>;
export type SummaryOutput = z.infer<typeof SummaryOutputSchema>;
export type CritiqueOutput = z.infer<typeof CritiqueOutputSchema>;

export interface LlmConfig {
  provider: string;
  model: string;
  googleApiKey?: string;
  openaiApiKey?: string;
  anthropicApiKey?: string;
  groqApiKey?: string;
}

export interface LlmAdapter {
  clusterStickies(stickies: BoardObject[]): Promise<ClusterOutput>;
  generateDiagram(prompt: string): Promise<DiagramOutput>;
  summarizeBoard(objects: BoardObject[]): Promise<SummaryOutput>;
  critiqueDesign(objects: BoardObject[]): Promise<CritiqueOutput>;
}

const CLUSTER_COLORS = ['#bfdbfe', '#bbf7d0', '#fbcfe8', '#fed7aa', '#e9d5ff', '#fef08a'];

function createDeterministicFallbackAdapter(): LlmAdapter {
  return {
    async clusterStickies(stickies: BoardObject[]): Promise<ClusterOutput> {
      const buckets: Array<{ themeLabel: string; keywords: string[]; notes: BoardObject[] }> = [
        { themeLabel: 'Performance & Scale', keywords: ['slow', 'latency', 'cache', 'scale', 'load', 'speed', 'fps', 'perf', 'redis', 'db', 'database', 'query'], notes: [] },
        { themeLabel: 'UX & Interface', keywords: ['ui', 'ux', 'design', 'button', 'canvas', 'zoom', 'pan', 'mobile', 'dark', 'font', 'color', 'layout', 'user'], notes: [] },
        { themeLabel: 'Bugs & Reliability', keywords: ['bug', 'fix', 'crash', 'error', 'fail', 'broken', 'issue', 'offline', 'sync', 'drop', 'flaky'], notes: [] },
        { themeLabel: 'Process & Collaboration', keywords: ['meeting', 'standup', 'pr', 'review', 'test', 'deploy', 'ci', 'team', 'doc', 'retro', 'sprint', 'plan'], notes: [] },
      ];
      const other: BoardObject[] = [];

      for (const note of stickies) {
        const lower = note.text.toLowerCase();
        const match = buckets.find((b) => b.keywords.some((k) => lower.includes(k)));
        if (match) match.notes.push(note);
        else other.push(note);
      }

      const active = buckets.filter((b) => b.notes.length > 0);
      if (other.length > 0) {
        active.push({ themeLabel: 'Ideas & General', keywords: [], notes: other });
      }

      // If everything landed in one bucket and there are >= 4 stickies, split cleanly into 2 themes
      if (active.length === 1 && stickies.length >= 4) {
        const mid = Math.ceil(stickies.length / 2);
        return {
          clusters: [
            { themeLabel: 'Theme A: Core Priorities', color: CLUSTER_COLORS[0], noteIds: stickies.slice(0, mid).map((s) => s.id) },
            { themeLabel: 'Theme B: Follow-up Ideas', color: CLUSTER_COLORS[1], noteIds: stickies.slice(mid).map((s) => s.id) },
          ],
        };
      }

      return {
        clusters: active.map((b, idx) => ({
          themeLabel: b.themeLabel,
          color: CLUSTER_COLORS[idx % CLUSTER_COLORS.length],
          noteIds: b.notes.map((n) => n.id),
        })),
      };
    },

    async generateDiagram(prompt: string): Promise<DiagramOutput> {
      const lower = prompt.toLowerCase();
      if (lower.includes('url') || lower.includes('shortener') || lower.includes('bitly')) {
        return {
          title: 'URL Shortener Architecture',
          nodes: [
            { id: 'client', type: 'ellipse', label: 'Client Browser', color: '#f3e8ff' },
            { id: 'cdn', type: 'rect', label: 'Edge CDN / WAF', color: '#e0f2fe' },
            { id: 'lb', type: 'rect', label: 'Load Balancer', color: '#e0f2fe' },
            { id: 'api', type: 'rect', label: 'URL Service API', color: '#bbf7d0' },
            { id: 'keygen', type: 'rect', label: 'Base62 ID Generator', color: '#fef08a' },
            { id: 'cache', type: 'rect', label: 'Redis Cache (Hot URLs)', color: '#fecaca' },
            { id: 'db', type: 'ellipse', label: 'PostgreSQL / KV Store', color: '#fed7aa' },
            { id: 'analytics', type: 'rect', label: 'Click Analytics Queue', color: '#e9d5ff' },
          ],
          edges: [
            { from: 'client', to: 'cdn', label: 'HTTPS' },
            { from: 'cdn', to: 'lb', label: 'route' },
            { from: 'lb', to: 'api', label: 'GET/POST' },
            { from: 'api', to: 'keygen', label: 'new key' },
            { from: 'api', to: 'cache', label: 'lookup' },
            { from: 'cache', to: 'db', label: 'cache miss' },
            { from: 'api', to: 'analytics', label: 'async event' },
          ],
        };
      }

      if (lower.includes('chat') || lower.includes('messaging') || lower.includes('slack')) {
        return {
          title: 'Realtime Chat Architecture',
          nodes: [
            { id: 'client', type: 'ellipse', label: 'Web / Mobile Clients', color: '#f3e8ff' },
            { id: 'gw', type: 'rect', label: 'WebSocket Gateway', color: '#e0f2fe' },
            { id: 'pubsub', type: 'rect', label: 'Redis Pub/Sub', color: '#fecaca' },
            { id: 'msg', type: 'rect', label: 'Message Service', color: '#bbf7d0' },
            { id: 'presence', type: 'rect', label: 'Presence Service', color: '#fef08a' },
            { id: 'db', type: 'ellipse', label: 'Messages DB', color: '#fed7aa' },
            { id: 'push', type: 'rect', label: 'Push Notifications', color: '#e9d5ff' },
          ],
          edges: [
            { from: 'client', to: 'gw', label: 'WSS' },
            { from: 'gw', to: 'pubsub', label: 'fanout' },
            { from: 'gw', to: 'presence', label: 'heartbeat' },
            { from: 'gw', to: 'msg', label: 'persist' },
            { from: 'msg', to: 'db', label: 'write' },
            { from: 'msg', to: 'push', label: 'offline alert' },
          ],
        };
      }

      if (lower.includes('ecommerce') || lower.includes('e-commerce') || lower.includes('shop') || lower.includes('checkout') || lower.includes('payment')) {
        return {
          title: 'E-Commerce Checkout Architecture',
          nodes: [
            { id: 'client', type: 'ellipse', label: 'Web / Mobile Storefront', color: '#f3e8ff' },
            { id: 'cdn', type: 'rect', label: 'CDN / Edge Cache', color: '#e0f2fe' },
            { id: 'api', type: 'rect', label: 'Checkout API Gateway', color: '#bbf7d0' },
            { id: 'cart', type: 'rect', label: 'Cart Service (Redis)', color: '#fecaca' },
            { id: 'inventory', type: 'rect', label: 'Inventory Service', color: '#fef08a' },
            { id: 'payment', type: 'rect', label: 'Payment Provider (Stripe)', color: '#e9d5ff' },
            { id: 'orders', type: 'ellipse', label: 'Orders PostgreSQL DB', color: '#fed7aa' },
            { id: 'events', type: 'rect', label: 'Order Events Queue', color: '#e0f2fe' },
          ],
          edges: [
            { from: 'client', to: 'cdn', label: 'HTTPS' },
            { from: 'cdn', to: 'api', label: 'POST /checkout' },
            { from: 'api', to: 'cart', label: 'read cart' },
            { from: 'api', to: 'inventory', label: 'reserve stock' },
            { from: 'api', to: 'payment', label: 'charge' },
            { from: 'api', to: 'orders', label: 'commit order' },
            { from: 'api', to: 'events', label: 'email/fulfill' },
          ],
        };
      }

      if (lower.includes('auth') || lower.includes('oauth') || lower.includes('sso') || lower.includes('login') || lower.includes('identity')) {
        return {
          title: 'OAuth2 / SSO Auth Architecture',
          nodes: [
            { id: 'user', type: 'ellipse', label: 'User Browser', color: '#f3e8ff' },
            { id: 'app', type: 'rect', label: 'Client Web App', color: '#e0f2fe' },
            { id: 'idp', type: 'rect', label: 'Identity Provider (OAuth2)', color: '#bbf7d0' },
            { id: 'auth', type: 'rect', label: 'Token / Auth Service', color: '#fef08a' },
            { id: 'sessions', type: 'rect', label: 'Redis Session Store', color: '#fecaca' },
            { id: 'usersdb', type: 'ellipse', label: 'Users DB (Argon2id)', color: '#fed7aa' },
            { id: 'audit', type: 'rect', label: 'Security Audit Log', color: '#e9d5ff' },
          ],
          edges: [
            { from: 'user', to: 'app', label: 'sign in' },
            { from: 'app', to: 'idp', label: 'PKCE redirect' },
            { from: 'idp', to: 'auth', label: 'auth code' },
            { from: 'auth', to: 'usersdb', label: 'verify user' },
            { from: 'auth', to: 'sessions', label: 'store refresh' },
            { from: 'auth', to: 'audit', label: 'log event' },
          ],
        };
      }

      if (lower.includes('video') || lower.includes('youtube') || lower.includes('netflix') || lower.includes('stream')) {
        return {
          title: 'Video Streaming Platform Architecture',
          nodes: [
            { id: 'creator', type: 'ellipse', label: 'Creator Upload', color: '#f3e8ff' },
            { id: 'viewer', type: 'ellipse', label: 'Viewers (HLS/DASH)', color: '#f3e8ff' },
            { id: 'upload', type: 'rect', label: 'Upload API + Presigned URL', color: '#e0f2fe' },
            { id: 'raw', type: 'ellipse', label: 'Object Storage (Raw)', color: '#fed7aa' },
            { id: 'transcode', type: 'rect', label: 'Transcode Worker Queue', color: '#fef08a' },
            { id: 'cdn', type: 'rect', label: 'Global Edge CDN', color: '#bbf7d0' },
            { id: 'meta', type: 'ellipse', label: 'Video Metadata DB', color: '#fecaca' },
          ],
          edges: [
            { from: 'creator', to: 'upload', label: 'request URL' },
            { from: 'upload', to: 'raw', label: 'upload chunks' },
            { from: 'raw', to: 'transcode', label: 'HLS encode' },
            { from: 'transcode', to: 'cdn', label: 'publish segments' },
            { from: 'viewer', to: 'cdn', label: 'stream video' },
            { from: 'viewer', to: 'meta', label: 'comments/views' },
          ],
        };
      }

      // General clean system diagram
      const shortTitle = prompt.length > 42 ? `${prompt.slice(0, 42)}...` : prompt;
      return {
        title: `Architecture: ${shortTitle}`,
        nodes: [
          { id: 'user', type: 'ellipse', label: 'User / Client', color: '#f3e8ff' },
          { id: 'gateway', type: 'rect', label: 'API Gateway', color: '#e0f2fe' },
          { id: 'service', type: 'rect', label: 'Core Application Service', color: '#bbf7d0' },
          { id: 'cache', type: 'rect', label: 'Cache / Redis', color: '#fecaca' },
          { id: 'queue', type: 'rect', label: 'Async Job Queue', color: '#fef08a' },
          { id: 'worker', type: 'rect', label: 'Background Worker', color: '#e9d5ff' },
          { id: 'db', type: 'ellipse', label: 'Primary Database', color: '#fed7aa' },
        ],
        edges: [
          { from: 'user', to: 'gateway', label: 'HTTPS' },
          { from: 'gateway', to: 'service', label: 'REST/RPC' },
          { from: 'service', to: 'cache', label: 'read-through' },
          { from: 'service', to: 'db', label: 'SQL' },
          { from: 'service', to: 'queue', label: 'enqueue' },
          { from: 'queue', to: 'worker', label: 'process' },
        ],
      };
    },

    async summarizeBoard(objects: BoardObject[]): Promise<SummaryOutput> {
      const frames = objects.filter((o) => o.type === 'frame' && o.text.trim());
      const stickies = objects.filter((o) => o.type === 'sticky' && o.text.trim());
      const shapes = objects.filter((o) => (o.type === 'rect' || o.type === 'ellipse') && o.text.trim());

      const keyThemes = frames.length > 0
        ? frames.slice(0, 6).map((f) => f.text.trim())
        : ['General Collaboration', 'Key Proposals', 'Next Steps'];

      const actionItems = stickies
        .slice(0, 5)
        .map((s, idx) => ({
          task: s.text.trim().slice(0, 120),
          priority: (idx === 0 ? 'high' : idx < 3 ? 'medium' : 'low') as 'high' | 'medium' | 'low',
        }));

      if (actionItems.length === 0) {
        actionItems.push({
          task: 'Review board diagram and assign owners to open components',
          priority: 'medium',
        });
      }

      return {
        executiveSummary: `This board contains ${objects.length} objects (${frames.length} frames, ${stickies.length} sticky notes, ${shapes.length} diagram shapes). Main focus areas include ${keyThemes.slice(0, 3).join(', ')}.`,
        keyThemes,
        decisions: [
          `Aligned on ${keyThemes.length} core workstream${keyThemes.length === 1 ? '' : 's'} captured on the canvas.`,
          'Convert high-priority items into tracked sprint tasks with owners.',
        ],
        actionItems,
      };
    },

    async critiqueDesign(objects: BoardObject[]): Promise<CritiqueOutput> {
      const nodes = objects.filter((o) => o.type === 'rect' || o.type === 'ellipse' || o.type === 'sticky');
      if (nodes.length === 0) return { critiques: [] };

      const connectors = objects.filter((o) => o.type === 'connector');
      const connectedIds = new Set<string>();
      for (const c of connectors) {
        if (c.fromId) connectedIds.add(c.fromId);
        if (c.toId) connectedIds.add(c.toId);
      }

      const critiques: CritiqueOutput['critiques'] = [];
      const allText = nodes.map((n) => n.text.toLowerCase()).join(' ');

      const dbNode = nodes.find((n) => /db|database|postgres|sql|mongo|store/i.test(n.text));
      if (dbNode && !/cache|redis|memcached/i.test(allText)) {
        critiques.push({
          targetObjectId: dbNode.id,
          severity: 'high',
          category: 'Scalability',
          critique: 'Database appears directly on the read/write path with no caching layer.',
          suggestion: 'Add a Redis read-through cache and consider read replicas for hot reads.',
        });
      } else if (dbNode) {
        critiques.push({
          targetObjectId: dbNode.id,
          severity: 'medium',
          category: 'Reliability',
          critique: 'Single primary database can become a Single Point of Failure (SPOF).',
          suggestion: 'Configure automated failover (primary + standby replica) and point-in-time backups.',
        });
      }

      const apiNode = nodes.find((n) => /api|service|server|gateway/i.test(n.text));
      if (apiNode && !/rate|limit|waf|auth/i.test(allText)) {
        critiques.push({
          targetObjectId: apiNode.id,
          severity: 'medium',
          category: 'Security',
          critique: 'No explicit rate limiting or auth enforcement shown at the API edge.',
          suggestion: 'Add token bucket rate limiting and JWT/RBAC middleware before hitting core services.',
        });
      }

      const isolated = nodes.find((n) => !connectedIds.has(n.id) && (n.type === 'rect' || n.type === 'ellipse'));
      if (isolated && critiques.length < 3) {
        critiques.push({
          targetObjectId: isolated.id,
          severity: 'low',
          category: 'Clarity',
          critique: `"${isolated.text || 'Component'}" has no incoming or outgoing connectors.`,
          suggestion: 'Connect it to its upstream caller and downstream dependency to clarify data flow.',
        });
      }

      if (critiques.length === 0) {
        critiques.push({
          targetObjectId: nodes[0].id,
          severity: 'medium',
          category: 'Observability',
          critique: 'Architecture lacks explicit monitoring, tracing, and alerting components.',
          suggestion: 'Add structured logging, distributed tracing (OpenTelemetry), and SLO alerts.',
        });
      }

      return { critiques: critiques.slice(0, 4) };
    },
  };
}

function getModel(config: LlmConfig) {
  const provider = config.provider.toLowerCase();
  if (provider === 'gemini' && config.googleApiKey) {
    const google = createGoogleGenerativeAI({ apiKey: config.googleApiKey });
    return google(config.model || 'gemini-2.5-flash');
  }
  if (provider === 'openai' && config.openaiApiKey) {
    const openai = createOpenAI({ apiKey: config.openaiApiKey });
    return openai(config.model || 'gpt-4o-mini');
  }
  if (provider === 'anthropic' && config.anthropicApiKey) {
    const anthropic = createAnthropic({ apiKey: config.anthropicApiKey });
    return anthropic(config.model || 'claude-3-5-sonnet-latest');
  }
  if (provider === 'groq' && config.groqApiKey) {
    const groq = createOpenAI({
      baseURL: 'https://api.groq.com/openai/v1',
      apiKey: config.groqApiKey,
    });
    return groq(config.model || 'llama-3.3-70b-versatile');
  }
  return null;
}

export function createLlmAdapter(config: LlmConfig): LlmAdapter {
  const fallback = createDeterministicFallbackAdapter();
  const model = getModel(config);

  if (!model || config.provider.toLowerCase() === 'mock') {
    return fallback;
  }

  return {
    async clusterStickies(stickies: BoardObject[]): Promise<ClusterOutput> {
      try {
        const list = stickies.map((s) => ({ id: s.id, text: s.text }));
        const { object } = await generateObject({
          model,
          schema: ClusterOutputSchema,
          prompt: `Group these sticky notes into 2 to 5 concise, meaningful theme clusters. Every sticky note ID must appear in exactly one cluster. Use soft hex pastel colors.\nNotes:\n${JSON.stringify(list)}`,
        });
        return object;
      } catch {
        return fallback.clusterStickies(stickies);
      }
    },

    async generateDiagram(prompt: string): Promise<DiagramOutput> {
      try {
        const { object } = await generateObject({
          model,
          schema: DiagramOutputSchema,
          prompt: `Design a clear, editable architecture diagram (5 to 9 nodes) for: "${prompt}". Use rect for services/caches/queues and ellipse for clients/databases. Ensure every edge references valid node IDs.`,
        });
        return object;
      } catch {
        return fallback.generateDiagram(prompt);
      }
    },

    async summarizeBoard(objects: BoardObject[]): Promise<SummaryOutput> {
      try {
        const compact = objects.slice(0, 150).map((o) => ({ type: o.type, text: o.text }));
        const { object } = await generateObject({
          model,
          schema: SummaryOutputSchema,
          prompt: `Summarize this collaborative whiteboard into an executive summary, key themes, decisions, and prioritized action items.\nObjects:\n${JSON.stringify(compact)}`,
        });
        return object;
      } catch {
        return fallback.summarizeBoard(objects);
      }
    },

    async critiqueDesign(objects: BoardObject[]): Promise<CritiqueOutput> {
      try {
        const compact = objects.slice(0, 100).map((o) => ({
          id: o.id,
          type: o.type,
          text: o.text,
          fromId: o.fromId,
          toId: o.toId,
        }));
        const { object } = await generateObject({
          model,
          schema: CritiqueOutputSchema,
          prompt: `Critique this system design whiteboard. Return 2 to 4 actionable architectural critiques anchored to exact existing targetObjectId values (bottlenecks, SPOFs, caching, security, observability).\nBoard:\n${JSON.stringify(compact)}`,
        });
        return object;
      } catch {
        return fallback.critiqueDesign(objects);
      }
    },
  };
}
