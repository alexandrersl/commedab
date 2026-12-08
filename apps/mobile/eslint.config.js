const { defineConfig } = require('eslint/config');
const expoConfig = require('eslint-config-expo/flat');

const powersync = {
  group: ['@powersync/*'],
  message: 'Les écrans passent par @commedab/data (specs techniques 2.9).',
};
const supabase = {
  group: ['@supabase/*'],
  message: "Supabase n'est appelé que depuis src/auth (specs techniques 5.1).",
};

const phosphor = {
  group: ['phosphor-react-native', 'phosphor-react-native/*'],
  message: 'Les icônes viennent de src/components/icons, le jeu fermé (specs techniques 11.2).',
};

module.exports = defineConfig([
  expoConfig,
  { ignores: ['dist/*', '.expo/*', 'public/powersync/*'] },
  {
    rules: { 'no-restricted-imports': ['error', { patterns: [powersync, supabase, phosphor] }] },
  },
  {
    files: ['src/auth/**'],
    rules: { 'no-restricted-imports': ['error', { patterns: [powersync, phosphor] }] },
  },
  {
    files: ['src/components/icons.tsx'],
    rules: { 'no-restricted-imports': ['error', { patterns: [powersync, supabase] }] },
  },
]);
