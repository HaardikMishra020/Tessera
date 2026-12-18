/** Module boundary rules. See docs/CONSTITUTION.md section 2. */
module.exports = {
  forbidden: [
    {
      name: 'no-core-to-modules',
      comment:
        "apps/ and packages/ are the generic core; they must not depend on any module. The one exception is the web app's generated module index (pnpm modules:gen, docs/adr/0011); a hand-written import anywhere else still fails.",
      severity: 'error',
      from: {
        path: '(^|/)(apps|packages)/',
        pathNot: '(^|/)apps/web/generated/modules\\.ts$',
      },
      to: { path: '(^|/)modules/' },
    },
    {
      name: 'no-module-to-module',
      comment:
        'Modules depend on packages/ only, never on each other. Cross-module needs go through events or the semantic layer.',
      severity: 'error',
      from: { path: '(^|/)modules/([^/]+)/' },
      to: { path: '(^|/)modules/', pathNot: '(^|/)modules/$2/' },
    },
    {
      name: 'no-packages-to-apps',
      comment: 'Shared packages never depend on an application.',
      severity: 'error',
      from: { path: '(^|/)packages/' },
      to: { path: '(^|/)apps/' },
    },
    {
      name: 'widget-schemas-stay-react-free',
      comment:
        'The API validates widget options through @tessera/widgets/schemas; that subpath must not reach the React side of the package. node_modules are excluded from this graph, so packages/widgets/test/schemas.test.ts scans the sources for direct React imports.',
      severity: 'error',
      from: { path: '(^|/)packages/widgets/src/schemas/' },
      to: { path: '(^|/)packages/widgets/src/(widgets|registry|gallery|core-widgets|types)' },
    },
    {
      name: 'no-circular',
      severity: 'error',
      from: {},
      to: { circular: true },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    exclude: { path: '(^|/)(node_modules|dist|\\.next|\\.turbo)/' },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.base.json' },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'default'],
      mainFields: ['module', 'main'],
    },
  },
};
