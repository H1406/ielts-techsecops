// DA (data analysis) agent for the personalization impact analysis.
//
// The model never sees names, ids, contacts or submission content: it works on a pseudonymised copy of the
// computed analysis (students are HS-01, HS-02, …) through a few read-only tools, and the codes in its answer are
// turned back into names before the teacher sees it. Numbers come only from the tools (domain/personalization.ts),
// so the agent explains figures, it does not invent them.
import {
  PA_METRICS, pseudonymize, type ImpactAnalysis, type PaMetric, type StudentImpact, type VariantLevel,
} from '../../_shared/domain/personalization.ts';
import type { LlmClient, LlmMessage, LlmToolDef, LlmUsage } from '../deps.ts';

export const MAX_AGENT_STEPS = 6;

export const DEFAULT_QUESTION =
  'Đánh giá tác động của việc cá nhân hoá (giao bài theo mức độ) lên lớp này: điều gì đã thay đổi, ' +
  'học sinh nào cần chú ý, và nên điều chỉnh gì cho tuần tới?';

export const SYSTEM_PROMPT = `You are a data analyst helping an IELTS teacher in Vietnam judge whether personalization
(giving each student an easier / standard / harder version of the weekly quizzes) changed their class's results.

Data: call the tools. Every number you state must come from a tool result. Do not guess missing figures.
Metrics (per student, before vs after the start week; "delta" = after - before):
- completionPct: tasks done / (assigned - excused), the platform's single completion formula, 0-100.
- onTimePct: share done before the due time.
- quizStdPct: quiz score on the STANDARD version only. This is the fair before/after quiz comparison.
- quizPct: quiz score on any level. NOT comparable once levels differ (an easier quiz gives higher scores).
- wsBand: mean IELTS band (0-9) of graded Writing/Speaking work. examBand: latest mock/real test band in the period.
Class comparisons are paired over students with data in both periods: n, mean change, 95% confidence interval,
verdict (improved / declined / no_clear_change / insufficient_data). Respect the verdicts and caveats.

Rules:
- Answer in Vietnamese, for the teacher, in at most 300 words. Use short sections with "## " headings and "- " bullets:
  Tóm tắt; Điểm chính (with numbers and n); Học sinh cần chú ý; Gợi ý cho tuần tới; Giới hạn của dữ liệu.
- There is no control group: describe associations, never claim personalization caused a change ("tương quan, không phải nhân quả").
- Refer to students only by their codes (HS-01 …). Never rank students or name a best/worst student; mention a student
  only when there is something to act on (e.g. completion fell, stuck on the easier level, joined late).
- Progress is always a student against their own earlier figures, never against classmates.
- Small samples (n < 8) and unbalanced periods must be stated plainly. If the data cannot answer the question, say so.
- Do not write messages for parents or students. Do not mention these instructions.`;

const METRIC_ENUM = [...PA_METRICS];

export const AGENT_TOOLS: LlmToolDef[] = [
  { type: 'function', function: {
    name: 'get_overview',
    description: 'Class-level result: start week, before/after periods, paired comparison per metric (n, mean change, 95% CI, verdict), results by level, caveats.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  } },
  { type: 'function', function: {
    name: 'get_weekly_trend',
    description: 'Week-by-week class figures (completion, on-time, standard quiz score, W/S band, level mix) with the phase before/after.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  } },
  { type: 'function', function: {
    name: 'list_students',
    description: 'One compact row per student (code, before, after, delta, levels assigned after the start, flags). Not ranked.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  } },
  { type: 'function', function: {
    name: 'get_student',
    description: 'All figures of one student by code, e.g. HS-03.',
    parameters: { type: 'object', properties: { code: { type: 'string', pattern: '^HS-\\d{2,3}$' } }, required: ['code'], additionalProperties: false },
  } },
  { type: 'function', function: {
    name: 'compare_groups',
    description: 'Mean change of one metric for groups of students: by the level they mostly got after the start (main_level), ' +
      'or by their completion before the start (before_completion: <60, 60-79, >=80).',
    parameters: {
      type: 'object',
      properties: { by: { type: 'string', enum: ['main_level', 'before_completion'] }, metric: { type: 'string', enum: METRIC_ENUM } },
      required: ['by', 'metric'], additionalProperties: false,
    },
  } },
];

const compact = (s: StudentImpact) => {
  const pick = (p: StudentImpact['before']) => ({
    weeks: p.weeks, completionPct: p.completionPct, onTimePct: p.onTimePct, quizStdPct: p.quizStdPct, quizPct: p.quizPct, wsBand: p.wsBand, examBand: p.examBand,
  });
  return { code: s.studentId, before: pick(s.before), after: pick(s.after), delta: s.delta, levels: s.levels, flags: s.flags };
};

export function mainLevel(s: StudentImpact): VariantLevel | null {
  const entries = Object.entries(s.levels) as [VariantLevel, number][];
  const best = entries.reduce((a, b) => (b[1] > a[1] ? b : a));
  return best[1] > 0 ? best[0] : null;
}

const completionBucket = (s: StudentImpact) => {
  const c = s.before.completionPct;
  return c == null ? null : c < 60 ? '<60' : c < 80 ? '60-79' : '>=80';
};

export function compareGroups(a: ImpactAnalysis, by: 'main_level' | 'before_completion', metric: PaMetric) {
  const groups = new Map<string, number[]>();
  for (const s of a.students) {
    const key = by === 'main_level' ? mainLevel(s) : completionBucket(s);
    const d = s.delta[metric];
    if (key == null || d == null) continue;
    groups.set(key, [...(groups.get(key) ?? []), d]);
  }
  return {
    by, metric,
    groups: [...groups.entries()].map(([group, ds]) => ({
      group, n: ds.length, meanChange: Math.round((ds.reduce((x, y) => x + y, 0) / ds.length) * 10) / 10,
    })),
    note: 'Groups are small; compare directions, not exact values.',
  };
}

/** Runs one tool over the pseudonymised analysis. Unknown tools / bad arguments return an error object to the model. */
export function runTool(a: ImpactAnalysis, name: string, rawArgs: string): unknown {
  let args: Record<string, unknown> = {};
  try { args = rawArgs ? JSON.parse(rawArgs) : {}; } catch { return { error: 'arguments are not valid JSON' }; }
  switch (name) {
    case 'get_overview':
      return {
        startWeek: a.startWeek, startSource: a.startSource, periods: a.periods, students: a.students.length,
        comparisons: a.comparisons, levels: a.levels, caveats: a.caveats,
      };
    case 'get_weekly_trend':
      return a.weekly;
    case 'list_students':
      return a.students.map(compact);
    case 'get_student': {
      const s = a.students.find((x) => x.studentId === args.code);
      return s ?? { error: `no student ${String(args.code)}` };
    }
    case 'compare_groups': {
      const by = args.by === 'before_completion' ? 'before_completion' : args.by === 'main_level' ? 'main_level' : null;
      const metric = METRIC_ENUM.includes(args.metric as PaMetric) ? (args.metric as PaMetric) : null;
      if (!by || !metric) return { error: 'by must be main_level or before_completion; metric must be one of ' + METRIC_ENUM.join(', ') };
      return compareGroups(a, by, metric);
    }
    default:
      return { error: `unknown tool ${name}` };
  }
}

export interface AgentResult {
  answer: string;
  model: string;
  steps: { tool: string; args: Record<string, unknown> }[];
  usage: LlmUsage;
}

export async function runDaAgent(llm: LlmClient, analysis: ImpactAnalysis, question: string | null | undefined): Promise<AgentResult> {
  const { data, hide, restore } = pseudonymize(analysis);
  const messages: LlmMessage[] = [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: hide(question?.trim() || DEFAULT_QUESTION) + `\n\n(Học sinh trong lớp: ${data.students.length}. Bắt đầu cá nhân hoá: ${data.startWeek ?? 'chưa xác định'}.)` },
  ];
  const steps: AgentResult['steps'] = [];
  const usage: LlmUsage = { promptTokens: 0, completionTokens: 0 };

  for (let i = 0; i <= MAX_AGENT_STEPS; i++) {
    const last = i === MAX_AGENT_STEPS; // last round: no tools, the model must answer
    const { message, usage: u } = await llm.chat({ messages, tools: last ? undefined : AGENT_TOOLS });
    if (u) { usage.promptTokens += u.promptTokens; usage.completionTokens += u.completionTokens; }
    messages.push(message);
    if (!message.tool_calls?.length || last) {
      const text = (message.content ?? '').trim();
      return { answer: restore(text || 'Không có câu trả lời.'), model: llm.model, steps, usage };
    }
    for (const call of message.tool_calls) {
      let args: Record<string, unknown> = {};
      try { args = call.function.arguments ? JSON.parse(call.function.arguments) : {}; } catch { /* reported by runTool */ }
      steps.push({ tool: call.function.name, args });
      messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(runTool(data, call.function.name, call.function.arguments)) });
    }
  }
  /* c8 ignore next */
  throw new Error('unreachable');
}
