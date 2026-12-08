import { join } from "node:path";

import { extensionBlock, withoutExtensions } from "../../plugin/index.js";
import { pluginIdentity, pluginSourcePath, writeJson } from "../shared.js";
import { catalogIdentity, type Catalog, type ResolvedPlugin } from "../../layout/index.js";
import type { VendorEmitContext } from "../../vendor/schema.js";

export const EXTENSION_KEY = "claude";
export const PLUGIN_MANIFEST_REL = ".claude-plugin/plugin.json";
export const CATALOG_REL = ".claude-plugin/marketplace.json";

export async function emitPluginManifest(ctx: VendorEmitContext): Promise<void> {
  const { manifest } = ctx.plugin;
  const dependencies = manifestDependencies(ctx.plugin);
  await writeJson(join(ctx.pluginOutDir, PLUGIN_MANIFEST_REL), {
    ...withoutExtensions(manifest),
    ...extensionBlock(manifest, EXTENSION_KEY),
    ...(dependencies.length > 0 ? { dependencies } : {}),
    ...pluginIdentity(manifest),
  });
}

function manifestDependencies(plugin: ResolvedPlugin): readonly unknown[] {
  const local = new Set<unknown>(plugin.dependencies);
  return [...plugin.dependencies, ...vendorDependencies(plugin).filter((d) => !local.has(d))];
}

function vendorDependencies(plugin: ResolvedPlugin): readonly unknown[] {
  const declared: unknown = extensionBlock(plugin.manifest, EXTENSION_KEY)["dependencies"];
  return Array.isArray(declared) ? (declared as readonly unknown[]) : [];
}

export async function emitCatalog(vendorDir: string, catalog: Catalog): Promise<void> {
  await writeJson(join(vendorDir, CATALOG_REL), {
    ...catalogIdentity(catalog),
    ...(catalog.extensions[EXTENSION_KEY] ?? {}),
    ...catalogIdentity(catalog),
    plugins: catalog.plugins.map((plugin) => ({
      name: plugin.name,
      source: pluginSourcePath(plugin.name),
      description: plugin.manifest.description,
    })),
  });
}
