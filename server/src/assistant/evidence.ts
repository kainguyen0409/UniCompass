import type { Benchmark, Milestone, Source, createTools } from "./tools.js";

type ToolState = ReturnType<typeof createTools>;
type Group = [string, Benchmark[]];

// Interleave schools before either the per-search cap or the request byte limit.
// Any prefix at least as long as the school count then represents every school.
export function balancedPrograms(groups: Map<string, Benchmark[]>) {
  const schools = new Map<string, Group[]>();
  for (const entry of groups) {
    const id = entry[1][0].universityId;
    if (!schools.has(id)) schools.set(id, []);
    schools.get(id)!.push(entry);
  }
  const ordered: Group[] = [];
  for (let i = 0; ordered.length < groups.size; i++) {
    for (const school of schools.values()) if (school[i]) ordered.push(school[i]);
  }
  return ordered;
}

export function programSummary(programRef: string, rows: Benchmark[]) {
  const { universityId, program, code, campus, admissionRound } = rows[0];
  return { programRef, university: universityId, program, code, campus, admissionRound,
    sourceIds: [...new Set(rows.map(r => r.sourceId))] };
}

export function cutoff({ methodLabel, score, scale, subjectGroups, sourceId, note }: Benchmark) {
  return { methodLabel, score, scale, subjectGroups, sourceId, note };
}

export function milestoneEvidence(m: Milestone, details: boolean) {
  return { id: m.id, title: m.title, displayDate: m.displayDate, status: m.status, sourceIds: m.sourceIds,
    ...(details && { plainLanguage: m.plainLanguage, checklist: m.checklist }) };
}

export function sourceEvidence(s: Source, details: boolean) {
  return { id: s.id, title: s.title, publisher: s.publisher,
    ...(details && { publishedAt: s.publishedAt, verifiedAt: s.verifiedAt, note: s.note }) };
}

function searchCounts(total: number, returned: number) {
  return { total, returned, partial: returned < total };
}

export function searchResult(total: number, programs: ReturnType<typeof programSummary>[]) {
  return { cycle: "2025", ...searchCounts(total, programs.length), programs };
}

function project(tools: ToolState, groups: Group[]) {
  const sourceIds = new Set(tools.requestedSources);
  const notes = new Map<string, string>();
  const programs = groups.map(([ref, rows]) => {
    const summary = programSummary(ref, rows);
    for (const id of summary.sourceIds) sourceIds.add(id);
    if (!tools.detailedPrograms.has(ref)) return summary;
    const methods = rows.map(row => {
      const { note, ...method } = cutoff(row);
      if (!note) return method;
      if (!notes.has(note)) notes.set(note, `n${notes.size + 1}`);
      return { ...method, noteId: notes.get(note) };
    });
    return { ...summary, methods };
  });
  const milestones = [...tools.milestones.values()].map(m => milestoneEvidence(m, tools.roadmap.details));
  for (const m of milestones) for (const id of m.sourceIds) sourceIds.add(id);
  const sources = [...tools.sources].filter(([id]) => sourceIds.has(id))
    .map(([id, source]) => sourceEvidence(source, tools.requestedSources.has(id)));
  return {
    cycle: "2025",
    searchSummary: searchCounts(tools.matchedPrograms.size, programs.length),
    programs,
    ...(notes.size && { notes: Object.fromEntries([...notes].map(([text, id]) => [id, text])) }),
    ...(tools.roadmap.checked && { milestoneSummary: {
      scope: "Các mốc UniCompass đã tra cứu, không phải quy trình bắt buộc cho mọi trường",
      total: milestones.length, completed: milestones.filter(m => m.status === "complete").length
    } }),
    milestones, sources
  };
}

export type Evidence = ReturnType<typeof project>;

export function buildEvidence(tools: ToolState, fits: (evidence: Evidence) => boolean) {
  const groups = balancedPrograms(tools.programs);
  const minimum = new Set(groups.map(([, rows]) => rows[0].universityId)).size;
  // Rebuild source and note lists after each removal. The caller checks the
  // full serialized request and rejects it if even the minimum cannot fit.
  let evidence = project(tools, groups);
  while (groups.length > minimum && !fits(evidence)) {
    groups.pop();
    evidence = project(tools, groups);
  }
  return evidence;
}
