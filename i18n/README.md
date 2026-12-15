# Translating Theatrum Ex Machina

Use [en.json](en.json) as the reference. Keep each section and message key intact. Translate the values and keep all interpolation parameters, such as `{{ fileName }}` and `{{ count }}`. You can reorder parameters to suit the language.

For changes to existing messages, check the singular and plural versions together. Review permanent deletion, recovery and other irreversible actions in context. Make sure the prompt explains what will change, what will be preserved and how to cancel.

## Adding a language

1. Create `i18n/<code>.json` using the two-letter language code.
2. Add the code to `SupportedLanguage` in [app-state.ts](../src/app/common/app-state.ts).
3. Register the file in [languages.ts](../src/app/common/languages.ts) and the native dialog loader in [system-messages.ts](../node/system-messages.ts).
4. Add the language’s own name to `languages` in [settings.component.ts](../src/app/components/settings/settings.component.ts).

## Checking translations

Run `npm run test:settings-workspace` from the repository root to check for missing messages, empty text and changed parameters. Run `npm run check` to check the language registrations and templates.

Choose the language in **Settings → Appearance**. Check the gallery controls, keyboard shortcuts and confirmations at normal and increased interface zoom. Cancel destructive prompts. Use a disposable catalogue when checking recovery prompts.
