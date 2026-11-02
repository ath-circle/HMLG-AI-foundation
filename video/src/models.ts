// Model numbers are real ones from "Export Product Download Sheet10292026.xlsx" (Catalog sheet).
// The first 12 are the batch that walks through the pipeline; two of them are real models
// whose Catalog rows have no long description or features, so they get filtered out.

// Taxonomies shown in the "Taxonomy prompt" stage.
export const PILLS = ["Sofa", "Recliner", "Sectional", "Accent", "Nightstand", "Dining"];

export type Item = { model: string; cat: number; lack?: boolean };

export const BATCH: Item[] = [
  { model: "8360TPE-3", cat: 0 },
  { model: "8489BLK-1PB", cat: 1 },
  { model: "2495-4", cat: 4, lack: true },
  { model: "5808-68", cat: 5 },
  { model: "8548GY-A2", cat: 2 },
  { model: "1006BEG-1", cat: 3 },
  { model: "9178SVNBR-3", cat: 0, lack: true },
  { model: "1553-4", cat: 4 },
  { model: "9724BLK-1", cat: 1 },
  { model: "9746BE-3", cat: 0 },
  { model: "1138NADG-1", cat: 3 },
  { model: "1958-96", cat: 5 },
];

const MORE = [
  "1534NPK-1EK",
  "1957-5",
  "3558-01RD",
  "4222BEG-1",
  "1450WH-15",
  "9301GRY-3",
  "8455GRY-3",
  "1534NPNA-1",
  "8555BE-AC",
  "1961-5",
  "3500-30",
  "5978CGS",
  "3590-15",
  "1961-9",
  "5507-24GYS",
  "5933-40",
  "1638-1",
  "8301BRW-2PW",
];

export const MODEL_LIST: string[] = [...BATCH.map((b) => b.model), ...MORE];
