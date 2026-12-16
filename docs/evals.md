# Evals

harness-kit has no eval engine. Evaluate a plugin with `claude plugin eval`, which runs each case in a fresh home and workspace, compares against a no-plugin baseline arm, and writes a scored report.

Put a plugin's cases in `plugins/<name>/claude/evals/`, in plugin-eval format (`prompt.md` plus `graders/*.md`, or `case.yaml`). `harness build` copies that directory byte-for-byte into the Claude build only; see [authoring.md](./authoring.md).

Build, then point `claude plugin eval` at the built plugin, and keep results outside the build:

```sh
harness build
claude plugin eval .harness/claude/plugins/<name> --no-publish \
  --output-dir .eval-results/<name> --report .eval-results/<name>/report.html
```

`claude plugin eval --help` lists the graders, ablation modes, and cost ceiling.
