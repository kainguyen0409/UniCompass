import { z } from "zod";
import pool from "../db.js";
import { universities, categories, emptyInterests, type Interests } from "../data/catalog.js";
import { readBenchmarks } from "../services/benchmarks.js";
import { readMilestones } from "../services/milestones.js";
import { readSources } from "../services/sources.js";
import { AssistantError, routeSchema } from "./contracts.js";
import { balancedPrograms, cutoff, milestoneEvidence, programSummary, searchResult, sourceEvidence } from "./evidence.js";

export const readers = { benchmarks: readBenchmarks, milestones: readMilestones, sources: readSources };
export type Readers = typeof readers;
export type Benchmark = Awaited<ReturnType<typeof readBenchmarks>>[number];
export type Milestone = Awaited<ReturnType<typeof readMilestones>>[number];
export type Source = Awaited<ReturnType<typeof readSources>>[number];
export type Student = { interests: Interests; completedTaskIds: string[] };
export async function readStudent(userId: number): Promise<Student> {
  const result = await pool.query(`SELECT interests, completed_task_ids FROM users
    LEFT JOIN user_progress ON users.id = user_progress.user_id WHERE users.id = $1`, [userId]);
  if (!result.rows.length) throw new AssistantError(401, "Tài khoản không còn tồn tại. Bạn đăng nhập lại nhé.");
  return { interests: result.rows[0].interests ?? emptyInterests(), completedTaskIds: result.rows[0].completed_task_ids ?? [] };
}
export const normalize = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase().trim();
export const programKey = (b: Benchmark) => JSON.stringify([b.universityId, b.programId, b.campus, b.cycle, b.admissionRound]);
const idList = (allowed: string[]) => z.array(z.string().refine(id => allowed.includes(id))).max(12);
const moreLookups = z.boolean().optional();
const detailLevel = z.enum(["summary", "details"]).optional();
const schemas = {
  search_programs: z.object({
    query: z.string().max(200), universityIds: idList(universities.map(x => x.id)),
    categoryIds: idList(categories.map(x => x.id)), useSavedInterests: z.boolean(), detailLevel, moreLookups
  }).strict(),
  get_program_details: z.object({ programRef: z.string().max(600), moreLookups }).strict(),
  get_my_roadmap: z.object({ route: routeSchema, detailLevel, moreLookups }).strict(),
  get_sources: z.object({ sourceIds: z.array(z.string().max(50)).min(1).max(12), moreLookups }).strict()
};
// Zod orders the fields. Search terms and ID filters are sets, but program references are opaque.
function lookupKey(name: string, data: z.infer<(typeof schemas)[keyof typeof schemas]>) {
  const { moreLookups, ...args } = data;
  const sorted = (items: string[]) => [...new Set(items)].sort();
  if ("query" in args) {
    args.query = sorted(normalize(args.query).split(/\s+/)).join(" ");
    args.universityIds = sorted(args.universityIds);
    args.categoryIds = sorted(args.categoryIds);
    args.detailLevel ??= "details";
  }
  if ("route" in args) args.detailLevel ??= "summary";
  if ("sourceIds" in args) args.sourceIds = sorted(args.sourceIds);
  return JSON.stringify([name, args]);
}
const descriptions = {
  search_programs: "Tìm chương trình 2025. CNTT dùng categoryIds computing. query chỉ chứa từ trong tên/mã/trường. Danh sách rỗng không giới hạn. Tối đa 12 kết quả. Dùng detailLevel=summary khi chỉ tìm danh sách, details (mặc định) cho điểm, phương thức hoặc so sánh.",
  get_program_details: "Chỉ dùng khi cần đọc phương thức hoặc điểm của một programRef để chọn lần tra cứu kế tiếp. search_programs đã lưu điểm cho câu trả lời.",
  get_my_roadmap: "Tra số bước, quy trình và tiến độ cá nhân trong lộ trình UniCompass 2025. route=all nếu không nêu phương thức. Dùng detailLevel=details cho hướng dẫn và việc cần làm, summary (mặc định) cho số bước, mốc, lịch và tiến độ.",
  get_sources: "Đọc metadata nguồn đã lưu. Không tải hoặc đọc toàn văn trang web."
};
export const toolDefinitions = Object.entries(schemas).map(([name, schema]) => ({
  type: "function" as const, name, description: descriptions[name as keyof typeof descriptions],
  parameters: z.toJSONSchema(schema), strict: false
}));
export function createTools(student: Student, db: Readers = readers) {
  const seen = new Set<string>();
  const programs = new Map<string, Benchmark[]>();
  const matchedPrograms = new Set<string>();
  const detailedPrograms = new Set<string>();
  const requestedSources = new Set<string>();
  const roadmap = { checked: false, details: false };
  const milestones = new Map<string, Milestone>();
  const sources = new Map<string, Source>();
  let allBenchmarks: Benchmark[] | undefined;
  let allSources: Source[] | undefined;
  async function attachSources(ids: string[]) {
    allSources ??= await db.sources();
    for (const id of ids) {
      const source = allSources.find(s => s.id === id);
      if (source) sources.set(id, source);
    }
  }
  return {
    programs, milestones, sources, matchedPrograms, detailedPrograms, requestedSources, roadmap,
    async execute(name: string, raw: unknown) {
      if (!Object.hasOwn(schemas, name)) throw new AssistantError(502, "Công cụ được yêu cầu không hợp lệ.");
      const args = schemas[name as keyof typeof schemas].safeParse(raw);
      if (!args.success) return { error: "Invalid arguments. Use the declared tool schema and catalog IDs." };
      const key = lookupKey(name, args.data);
      if (seen.has(key)) return { duplicate: true };
      seen.add(key);
      if ("query" in args.data) {
        const a = args.data;
        allBenchmarks ??= await db.benchmarks();
        const matches = (b: Benchmark, i: Interests) => (!i.universityIds.length || i.universityIds.includes(b.universityId)) && (!i.categoryIds.length || b.categoryIds.some((id: string) => i.categoryIds.includes(id)));
        const words = normalize(a.query).split(/\s+/).filter(Boolean);
        const groups = new Map<string, Benchmark[]>();
        for (const b of allBenchmarks) {
          if (String(b.cycle) !== "2025") continue;
          const text = normalize([b.university, universities.find(u => u.id === b.universityId)?.shortName, b.program, b.code, b.campus].join(" "));
          if (!matches(b, a) || (a.useSavedInterests && !matches(b, student.interests)) || !words.every(w => text.includes(w))) continue;
          const key = programKey(b);
          groups.set(key, [...(groups.get(key) ?? []), b]);
        }
        for (const key of groups.keys()) matchedPrograms.add(key);
        const selected = balancedPrograms(groups).slice(0, 12);
        for (const [key, rows] of selected) {
          programs.set(key, rows);
          if (a.detailLevel !== "summary") detailedPrograms.add(key);
        }
        await attachSources(selected.flatMap(([, rows]) => rows.map(b => b.sourceId)));
        return searchResult(groups.size, selected.map(([ref, rows]) => programSummary(ref, rows)));
      }
      if ("programRef" in args.data) {
        const { programRef } = args.data;
        const rows = programs.get(programRef);
        if (!rows) return { error: "Unknown programRef. Search programs first." };
        detailedPrograms.add(programRef);
        return { programRef, records: rows.map(cutoff) };
      }
      if ("route" in args.data) {
        const { route, detailLevel } = args.data;
        const rows = await db.milestones(route);
        roadmap.checked = true;
        roadmap.details ||= detailLevel === "details";
        const next = rows.find(m => !student.completedTaskIds.includes(m.id));
        for (const row of rows) milestones.set(row.id, { ...row, status: student.completedTaskIds.includes(row.id) ? "complete" : row.id === next?.id ? "next" : "later" });
        await attachSources(rows.flatMap(m => m.sourceIds));
        return { cycle: "2025", route, totalMilestones: rows.length, completedMilestones: rows.filter(m => student.completedTaskIds.includes(m.id)).length, nextMilestoneId: next?.id ?? null,
          milestones: rows.map(m => milestoneEvidence(milestones.get(m.id)!, roadmap.details)) };
      }
      const sourceIds = [...new Set(args.data.sourceIds)];
      await attachSources(sourceIds);
      for (const id of sourceIds) requestedSources.add(id);
      return { sources: sourceIds.flatMap(id => sources.has(id) ? [sourceEvidence(sources.get(id)!, true)] : []),
        missingIds: sourceIds.filter(id => !sources.has(id)) };
    }
  };
}
