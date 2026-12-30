/** A font file, bundled with the Worker as its bytes (`rules` in wrangler.toml). */
declare module "*.woff2" {
  const bytes: ArrayBuffer;
  export default bytes;
}
