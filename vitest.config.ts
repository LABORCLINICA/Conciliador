import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react-swc";
import path from "path";

export default defineConfig({
  plugins: [react()],
  resolve: { alias: { "@": path.resolve(__dirname, "./src") } },
  test: {
    environment: "jsdom",
    globals: true,
    include: ["src/**/*.test.{ts,tsx}", "scripts/**/*.test.ts"],
    setupFiles: ["./src/test/setup.ts"],
    // Valores fixos para os testes não dependerem de um .env local.
    env: {
      VITE_SUPABASE_URL: "https://supabase.teste.local",
      VITE_SUPABASE_PUBLISHABLE_KEY: "chave-publica-de-teste",
      VITE_HUB_URL: "https://hub.teste.local",
    },
  },
});
