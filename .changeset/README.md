# Changesets

Each file here is one release note for the `perfly` package. Add one in every PR that changes what the package ships:

```sh
npx @changesets/cli@2.31.1 add
```

On `main`, the Release workflow opens a **Version Packages** PR from these files. Merging that PR publishes to npm (trusted publishing, no token) and makes the tag and the GitHub release. Do not edit `version` or `CHANGELOG.md` by hand.
