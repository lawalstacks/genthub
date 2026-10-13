/** Vite `?raw` import support for migration SQL files in tests. */
declare module "*.sql?raw" {
  const content: string;
  export default content;
}