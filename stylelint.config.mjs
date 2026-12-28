export default {
  extends: ['stylelint-config-standard'],
  ignoreFiles: ['node_modules/**', 'dist/**', 'dist-web/**', 'dist-ios/**', 'vendor/**'],
  rules: {
    // Kaputtes CSS
    'color-no-invalid-hex': true,
    'block-no-empty': true,
    'no-duplicate-selectors': null,
    // Nur für die Einstellung „Weniger Bewegung“ und das Attribut hidden erlaubt
    'declaration-no-important': [true, { severity: 'warning' }],
    'declaration-property-value-disallowed-list': [
      { transition: [/\ball\b/] },
      { severity: 'warning', message: 'Statt transition: all die Eigenschaften nennen, die sich ändern.' }
    ],
    // Reine Stilfragen
    'selector-class-pattern': null,
    'selector-id-pattern': null,
    'custom-property-pattern': null,
    'keyframes-name-pattern': null,
    'media-feature-range-notation': null,
    'color-function-notation': null,
    'alpha-value-notation': null,
    'color-hex-length': null,
    'rule-empty-line-before': null,
    'declaration-empty-line-before': null,
    'custom-property-empty-line-before': null,
    'comment-empty-line-before': null,
    'at-rule-empty-line-before': null,
    'shorthand-property-no-redundant-values': null,
    'declaration-block-no-redundant-longhand-properties': null,
    'selector-not-notation': null,
    'value-keyword-case': null,
    'font-family-name-quotes': null,
    'length-zero-no-unit': null,
    'property-no-vendor-prefix': null,
    'value-no-vendor-prefix': null,
    'selector-no-vendor-prefix': null,
    'no-descending-specificity': null,
    'color-function-alias-notation': null,
    'declaration-block-no-shorthand-property-overrides': null,
    'font-family-no-missing-generic-family-keyword': null,
    'import-notation': null
  }
};
