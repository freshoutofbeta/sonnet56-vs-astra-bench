// Independent expected values, computed from the grader's own copy of the seed data.
import { readFileSync } from 'node:fs';

const seed = JSON.parse(readFileSync(new URL('../fixtures/seed.json', import.meta.url), 'utf8'));
export const NOW = seed.asOf;
export const incidents = seed.incidents;
export const slaDaily = seed.slaDaily;
export const byId = new Map(incidents.map((i) => [i.id, i]));

const TARGET = { P1: 60, P2: 240, P3: 720, P4: 1440 };
export const CSV_COLUMNS = [
  'id', 'title', 'severity', 'status', 'service', 'assignee', 'createdAt', 'resolvedAt', 'pausedMinutes',
];

export function expectedSla(incident) {
  const end = Date.parse(incident.resolvedAt ?? NOW);
  const raw = Math.floor((end - Date.parse(incident.createdAt)) / 60_000);
  const elapsedMinutes = Math.max(0, raw - incident.pausedMinutes);
  const targetMinutes = TARGET[incident.severity];
  const remainingMinutes = targetMinutes - elapsedMinutes;
  const breached = elapsedMinutes > targetMinutes;
  const state =
    incident.status === 'resolved'
      ? breached ? 'missed' : 'met'
      : breached ? 'breached' : remainingMinutes <= targetMinutes * 0.25 ? 'at_risk' : 'on_track';
  return { targetMinutes, elapsedMinutes, remainingMinutes, breached, state };
}

/** Matching incident ids: newest first, same instant by id descending. */
export function expectedIds({ severity, status, q } = {}) {
  const needle = q?.toLowerCase();
  return incidents
    .filter((i) => !severity || i.severity === severity)
    .filter((i) => !status || i.status === status)
    .filter((i) => !needle || [i.id, i.title, i.service, i.assignee].some((v) => v.toLowerCase().includes(needle)))
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || (a.id < b.id ? 1 : -1))
    .map((i) => i.id);
}

export const expectedCell = (value) => {
  const text = String(value ?? '');
  return /^[=+\-@]/.test(text) ? `'${text}` : text;
};
