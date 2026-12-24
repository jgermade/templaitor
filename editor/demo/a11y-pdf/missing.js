// In place of a11y-pdf's packages when vendor/a11y-pdf was not built: the engine sees a11y-pdf as not installed.
export const version = null
const missing = () => { throw new Error('this demo was built without a11y-pdf') }
export { missing as createRenderer, missing as createChecker }
