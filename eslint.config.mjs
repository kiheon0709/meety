import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // 음성 서버 파이썬 가상환경 (설치된 패키지 안의 JS)
    "voice/.venv/**",
    // 에이전트 워크트리와 문 전용 자리 (본 폴더 린트가 남의 작업 사본까지 훑지 않게)
    ".claude/**",
  ]),
]);

export default eslintConfig;
