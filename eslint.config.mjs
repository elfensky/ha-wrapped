import js from '@eslint/js'
import { defineConfig, globalIgnores } from 'eslint/config'
import tseslint from 'typescript-eslint'

export default defineConfig(
  globalIgnores(['docs', 'files', '.superpowers', 'dist']),
  js.configs.recommended,
  tseslint.configs.recommended,
)
