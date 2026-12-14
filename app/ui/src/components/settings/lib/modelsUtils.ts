import type { FetchedModel, ModelItem } from "../../../bridge";
import { sortModelRows } from "./modelOrder";

/** Convert checked /models rows into model items, skipping ids already configured. */
export function buildModelsFromFetchedSelection(fetchedModels: FetchedModel[], selectedModelIds: string[], existingModels: ModelItem[]): ModelItem[] {
  const existingIds = new Set(existingModels.map((model) => model.id));
  const selectedIds = new Set(selectedModelIds);
  const result = fetchedModels
    .filter((model) => selectedIds.has(model.id) && !existingIds.has(model.id))
    .map((model) => {
      const item: ModelItem = {
        id: model.id,
        name: model.name ?? model.id,
      };
      if (model.contextWindow != null) item.contextWindow = model.contextWindow;
      if (model.maxTokens != null) item.maxTokens = model.maxTokens;
      if (model.reasoning !== undefined) item.reasoning = model.reasoning;
      if (model.thinkingLevelMap) item.thinkingLevelMap = { ...model.thinkingLevelMap };
      if (model.input && model.input.length > 0) item.input = [...model.input];
      else if (model.images === true) item.input = ["text", "image"];
      return item;
    });
  return sortModelRows(result);
}
