import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { ProviderRegistry } from "../../../apps/server/src/extensionApi.ts";
import { botvisPublishingModels } from "../../shared/src/botModel.ts";
import { ValidationError } from "./errors.ts";

export const readPublishingModels = Effect.gen(function* () {
  const registry = yield* Effect.serviceOption(ProviderRegistry);
  const providers = Option.isSome(registry)
    ? yield* registry.value.getProviders.pipe(Effect.orElseSucceed(() => []))
    : [];
  return botvisPublishingModels(providers);
});

export function requirePublishingModel(models: ReadonlyMap<string, string>, slug: unknown) {
  if (typeof slug !== "string" || !models.has(slug)) {
    throw new ValidationError("Choose a default model from the Botvis provider before publishing.");
  }
  return slug;
}
