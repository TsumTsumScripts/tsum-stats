// Modules wrangler bundles from files: the fonts as bytes (rules in wrangler.jsonc), resvg's
// wasm compiled.
declare module "*.ttf" {
  const bytes: ArrayBuffer;
  export default bytes;
}
declare module "*.wasm" {
  const module: WebAssembly.Module;
  export default module;
}
