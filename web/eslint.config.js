import { eslint_config } from 'airier'

export default [
    ...eslint_config,
    {
        ignores: [ `dist/**` ],
        languageOptions: {
            globals: { __APP_VERSION__: `readonly` },
            parserOptions: {
                ecmaFeatures: { jsx: true },
            },
        },
    },
]
