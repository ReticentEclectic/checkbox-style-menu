import { defineConfig, globalIgnores } from 'eslint/config';
import obsidianmd from 'eslint-plugin-obsidianmd';

export default defineConfig([
    // Build output and the Node build scripts are not plugin source
    globalIgnores(['node_modules', 'main.js', 'esbuild.config.mjs', 'version-bump.mjs']),

    // Obsidian's community plugin rules (the same ones the plugin scorecard runs),
    // plus ESLint core and typescript-eslint's type-checked rules
    ...obsidianmd.configs.recommended,

    {
        languageOptions: {
            parserOptions: {
                projectService: {
                    allowDefaultProject: ['eslint.config.*', 'tests/*.test.mjs'],
                },
            },
        },
    },

    // Carried over from the previous config
    {
        files: ['**/*.ts'],
        rules: {
            'no-unused-vars': 'off',
            '@typescript-eslint/no-unused-vars': ['error', { args: 'none' }],
            '@typescript-eslint/ban-ts-comment': 'off',
            '@typescript-eslint/no-empty-function': 'off',
            'no-prototype-builtins': 'off',
        },
    },
]);
