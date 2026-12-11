import { BadRequestException } from '@nestjs/common';
import { RiceStage } from '@prisma/client';

// Milestone 7: the product stage shown to buyers, in one place.
export const STAGE_LABELS: Record<RiceStage, string> = {
  PADDY: 'Paddy',
  BROWN_RICE: 'Brown rice',
  MILLED_WHITE: 'Milled white',
  WHITE_RICE: 'White rice',
  PARBOILED: 'Parboiled',
};

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** "MILLED_WHITE", "Milled white" and "milled-white" all mean the same stage. */
export function stageFromText(text: string): RiceStage | null {
  const n = norm(text);
  for (const [value, label] of Object.entries(STAGE_LABELS)) {
    if (norm(value) === n || norm(label) === n) return value as RiceStage;
  }
  return null;
}

/** `stage` query value: one stage or a comma-separated list. Unknown names are a 400, not a 500. */
export function parseStageFilter(input: string): RiceStage[] {
  const out: RiceStage[] = [];
  for (const part of input.split(',').map((p) => p.trim()).filter(Boolean)) {
    const stage = stageFromText(part);
    if (!stage) {
      throw new BadRequestException(`"${part}" is not a known stage. Use: ${Object.values(STAGE_LABELS).join(', ')}`);
    }
    if (!out.includes(stage)) out.push(stage);
  }
  return out;
}

/** Stages whose name contains the free-text search, so searching "paddy" finds paddy listings. */
export function stagesMatchingSearch(search: string): RiceStage[] {
  const n = norm(search);
  if (n.length < 3) return [];
  return (Object.keys(STAGE_LABELS) as RiceStage[]).filter((v) => norm(v).includes(n) || norm(STAGE_LABELS[v]).includes(n));
}

/** Splits a `stage` filter into rice stages and catalogue stage names (other crops). */
export function splitStageFilter(input: string): { rice: RiceStage[]; names: string[] } {
  const rice: RiceStage[] = []; const names: string[] = [];
  for (const part of input.split(',').map((p) => p.trim()).filter(Boolean)) {
    const stage = stageFromText(part);
    if (stage) { if (!rice.includes(stage)) rice.push(stage); }
    else if (!names.some((n) => n.toLowerCase() === part.toLowerCase())) names.push(part);
  }
  return { rice, names };
}
