// Personalization impact analysis for the teacher: before vs after the class started getting work at different
// levels, plus an optional DA agent (DeepSeek) that explains the figures. Teacher only (report.review on the
// class): it lists every student's figures (BR-06, FR-I05). The agent sees a pseudonymised copy only.
import { createRoute, z } from '@hono/zod-openapi';
import { analyzePersonalization } from '../../_shared/domain/personalization.ts';
import type { Deps, UserRepo } from '../deps.ts';
import type { RouteModule } from '../lib/app_types.ts';
import { ApiError, forbidden } from '../lib/errors.ts';
import { requireUser } from '../lib/guards.ts';
import { errorResponse, LocalDate, security, Uuid } from '../lib/schemas.ts';
import { runDaAgent } from '../services/da_agent.ts';

const Query = z.object({
  classId: Uuid,
  start: LocalDate.optional().openapi({ description: 'Monday of the first personalized week. Default: detected from the variant levels.' }),
});

const Analysis = z.object({
  classId: z.string(), className: z.string(), asOf: z.string(), startWeek: z.string().nullable(),
  startSource: z.enum(['detected', 'chosen', 'none']),
  periods: z.any(), comparisons: z.array(z.any()), weekly: z.array(z.any()), levels: z.array(z.any()),
  students: z.array(z.any()), caveats: z.array(z.object({ code: z.string(), count: z.number().optional() })),
}).openapi('PersonalizationImpact');

const getImpact = createRoute({
  method: 'get', path: '/api/analytics/personalization', tags: ['Analytics'], security: security.bearer,
  summary: 'Before/after personalization analysis of one class',
  description:
    'Needs report.review on the class. Splits the class history at the first week in which an exercise was given in ' +
    'two or more levels (or at `start`), and compares each student with themselves: BR-03 completion and on-time rate, ' +
    'standard-level quiz score (comparable), any-level quiz score (not comparable), W/S band, mock-test band. Class ' +
    'figures are paired over students with data in both periods, with a 95% CI and a verdict; caveats explain limits.',
  request: { query: Query },
  responses: {
    200: { description: 'Analysis', content: { 'application/json': { schema: Analysis } } },
    401: errorResponse('Not signed in'), 403: errorResponse('Needs report.review on the class'),
  },
});

const AskBody = z.object({
  classId: Uuid,
  start: LocalDate.optional(),
  question: z.string().max(500).optional().openapi({ description: 'Teacher question in Vietnamese or English. Default: overall impact.' }),
});

const ask = createRoute({
  method: 'post', path: '/api/analytics/personalization/ask', tags: ['Analytics'], security: security.bearer,
  summary: 'Ask the DA agent about the personalization analysis',
  description:
    'Needs report.review on the class and DEEPSEEK_API_KEY on the server (503 otherwise). The model gets a pseudonymised ' +
    'copy of the analysis (students as HS-01…, no ids, contacts or submission content) through read-only tools; codes in ' +
    'the answer are turned back into names. Answer in Vietnamese, ≤ 300 words, correlation not causation.',
  request: { body: { content: { 'application/json': { schema: AskBody } }, required: true } },
  responses: {
    200: { description: 'Answer', content: { 'application/json': { schema: z.object({
      answer: z.string(), model: z.string(),
      steps: z.array(z.object({ tool: z.string(), args: z.record(z.string(), z.unknown()) })),
      usage: z.object({ promptTokens: z.number(), completionTokens: z.number() }),
    }).openapi('AgentAnswer') } } },
    401: errorResponse('Not signed in'), 403: errorResponse('Needs report.review on the class'),
    429: errorResponse('Model API rate limit'), 502: errorResponse('Model API error'), 503: errorResponse('Agent not configured'),
  },
});

async function load(deps: Deps, repo: UserRepo, classId: string, start: string | undefined) {
  if (!(await repo.canClass(classId, 'report.review'))) throw forbidden();
  const ds = await repo.personalizationDataset(classId);
  return analyzePersonalization(ds, { startWeek: start ?? null });
}

export const analyticsRoutes: RouteModule = (app, deps) => {
  app.openapi(getImpact, async (c) => {
    const { repo } = await requireUser(c, deps);
    const { classId, start } = c.req.valid('query');
    return c.json(await load(deps, repo, classId, start), 200);
  });

  app.openapi(ask, async (c) => {
    const { repo } = await requireUser(c, deps);
    const { classId, start, question } = c.req.valid('json');
    if (!deps.llm) throw new ApiError(503, 'agent_not_configured', 'The DA agent needs DEEPSEEK_API_KEY on the server');
    const analysis = await load(deps, repo, classId, start);
    const r = await runDaAgent(deps.llm, analysis, question);
    // Never log the question or the answer: they hold class figures.
    deps.log('info', 'da agent answered', {
      request_id: c.get('requestId'), class_id: classId, model: r.model, steps: r.steps.length,
      prompt_tokens: r.usage.promptTokens, completion_tokens: r.usage.completionTokens,
    });
    return c.json(r, 200);
  });
};
