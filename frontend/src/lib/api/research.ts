import { apiFetch } from "./client";
import type { ResearchCompanyList, ResearchReportDetail, ResearchThemeDetail } from "@/lib/types/research";

export const researchApi = {
  companies: () => apiFetch<ResearchCompanyList>("/api/v1/research/companies"),
  theme: (themeId: string) => apiFetch<ResearchThemeDetail>(`/api/v1/research/themes/${encodeURIComponent(themeId)}`),
  report: (reportId: string, snapshot?: string) =>
    apiFetch<ResearchReportDetail>(`/api/v1/research/reports/${encodeURIComponent(reportId)}${snapshot ? `?snapshot=${encodeURIComponent(snapshot)}` : ""}`),
};
