import * as esbuild from "esbuild";
import path from "path";
import { fileURLToPath } from "url";

const root = path.dirname(fileURLToPath(import.meta.url));

const result = await esbuild.build({
  entryPoints: [path.join(root, "src/server.ts")],
  outfile: path.join(root, "dist/server.js"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  packages: "external",
  sourcemap: true,
  plugins: [
    {
      name: "backend-path-alias",
      setup(build) {
        build.onResolve({ filter: /^@\// }, async (args) => {
          const resolved = await build.resolve(`./${args.path.slice(2)}`, {
            resolveDir: path.join(root, "src"),
            kind: args.kind,
          });
          return { path: resolved.path, errors: resolved.errors, warnings: resolved.warnings };
        });
      },
    },
  ],
});

if (result.errors.length > 0) {
  process.exit(1);
}
