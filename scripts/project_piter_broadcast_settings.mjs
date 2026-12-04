import { createHash } from "node:crypto";
import { link, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const piterStationId = "1ea77cbf-bc36-49a1-96d6-f35c216a409b";
const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export function projectPiterBroadcastSettings(stations, currentProjection) {
  if (!Array.isArray(stations) || !isRecord(currentProjection)) {
    throw new Error("Ожидаются список станций ЦУП и объект настроек Node-RED");
  }
  const rows = stations.filter((station) => station?.stationId === "Piter");
  const targets = rows.length === 1 ? rows[0].tournamentBroadcastTargets : null;
  const first = targets?.right_arena;
  const second = targets?.left_arena;
  if (typeof first !== "string" || typeof second !== "string"
    || !uuid.test(first) || !uuid.test(second) || first.toLowerCase() === second.toLowerCase()) {
    throw new Error("В карточке Piter должны быть сохранены два разных UUID приставок");
  }
  const existing = currentProjection[piterStationId];
  if (existing !== undefined && typeof existing !== "string" && !isRecord(existing)) {
    throw new Error("Текущая конфигурация Питера имеет неизвестный формат");
  }
  const previous = typeof existing === "string" ? { tournamentBroadcastBoxId: existing } : existing;
  return {
    ...currentProjection,
    [piterStationId]: {
      ...previous,
      tournamentBroadcastTargets: { right_arena: first.toLowerCase(), left_arena: second.toLowerCase() },
    },
  };
}

async function main(args) {
  if (args.length !== 3) {
    throw new Error("Укажите три файла: станции ЦУП, текущая проекция, новая проекция");
  }
  const [stationsPath, currentPath, outputPath] = args.map((path) => resolve(path));
  const readJson = async (path) => JSON.parse(await readFile(path, "utf8"));
  const [stations, current] = await Promise.all([readJson(stationsPath), readJson(currentPath)]);
  const snapshot = JSON.stringify(projectPiterBroadcastSettings(stations, current));
  const tempDir = await mkdtemp(resolve(dirname(outputPath), ".piter-broadcast-"));
  try {
    const candidatePath = resolve(tempDir, "candidate.json");
    await writeFile(candidatePath, snapshot, { mode: 0o600 });
    await link(candidatePath, outputPath);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
  console.log(`Проекция подготовлена. SHA-256 ${createHash("sha256").update(snapshot).digest("hex")}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    if (error instanceof SyntaxError) {
      console.error("Входной файл содержит некорректный JSON");
    } else {
      console.error(error.message);
    }
    process.exitCode = 1;
  });
}
