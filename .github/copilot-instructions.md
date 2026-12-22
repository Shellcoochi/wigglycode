# WigglyCode development instructions

## Project overview

Read [the project map](../LOWCODE_DEVELOPMENT_README.md) and [architecture](../studio/TECHNOLOGY.md) for the current module boundaries. Source, dependencies, build commands and tests live under `studio/`.

- Use semantic search and follow existing imports before introducing a new abstraction. Confirm the intended meaning of every field, component and command.
- The main process owns local files, model credentials and process lifecycle. Keep the preload interface narrow and typed. Preserve renderer isolation.
- Designer, preview and generated application share the same render tree. Update model validation, server authorization, templates and export logic together when changing an operation.
- Dispose event subscriptions, observers, open handles and temporary resources in the corresponding lifecycle.

## Validation

Always type-check before testing. Run `npm run typecheck` in `studio/`. Resolve any errors before continuing. Use `npm run test:offline` for the complete build and tests without application listeners. The integration suite `npm test` starts temporary services. Respect any restrictions on launching services or additional desktop instances. Check `git diff --check` before committing.

## Coding Guidelines

### Indentation

We use tabs, not spaces.

### Naming Conventions

- Use PascalCase for `type` names
- Use PascalCase for `enum` values
- Use camelCase for `function` and `method` names
- Use camelCase for `property` names and `local variables`
- Use whole words in names when possible

### Types

- Do not export `types` or `functions` unless you need to share it across multiple components
- Do not introduce new `types` or `values` to the global namespace

### Comments

- Use JSDoc style comments for `functions`, `interfaces`, `enums`, and `classes`

### User interface

Use the existing Chinese terminology, CSS tokens, dialogs and controls. Keep the visual hierarchy focused on the current task. Preserve accessible names and keyboard navigation. Keep user-facing errors in the relevant editor.

### Style

- Use arrow functions `=>` over anonymous function expressions
- Only surround arrow function parameters when necessary. For example, `(x) => x + x` is wrong but the following are correct:

```typescript
x => x + x
(x, y) => x + y
<T>(x: T, y: T) => x === y
```

- Always surround loop and conditional bodies with curly braces
- Open curly braces always go on the same line as whatever necessitates them
- Parenthesized constructs should have no surrounding whitespace. A single space follows commas, colons, and semicolons in those constructs. For example:

```typescript
for (let i = 0, n = str.length; i < 10; i++) {
    if (x < 10) {
        foo();
    }
}
function f(x: number, y: string): void { }
```

- Whenever possible, in top-level scopes, use `export function x(…) {…}` instead of `export const x = (…) => {…}`. One advantage of using the `function` keyword is that the stack trace shows a good name when debugging.

### Code Quality

- All files must include Microsoft copyright header
- Prefer `async` and `await` over `Promise` and `then` calls
- Use the project’s existing localization and message conventions for user-facing text.
- Don't add tests to the wrong test suite (e.g., adding to end of file instead of inside relevant suite)
- Look for existing test patterns before creating new structures
- Use `describe` and `test` consistently with existing patterns
- Prefer regex capture groups with names over numbered capture groups.
- If you create any temporary new files, scripts, or helper files for iteration, clean up these files by removing them at the end of the task
- Never duplicate imports. Always reuse existing imports if they are present.
- When removing an import, do not leave behind blank lines where the import was. Ensure the surrounding code remains compact.
- Do not use `any` or `unknown` as the type for variables, parameters, or return values unless absolutely necessary. If they need type annotations, they should have proper types or interfaces defined.
