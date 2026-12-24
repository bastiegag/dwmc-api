import { appendFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export const formatPreflightFailureReport = ({ environment, sourceSha }) => {
    const selectedEnvironment =
        environment === 'staging' || environment === 'production' ? environment : 'not validated'
    const validatedSha = /^[0-9a-f]{40}$/i.test(sourceSha ?? '') ? sourceSha : 'not validated'

    return [
        '## Database migration report',
        '',
        `- Environment: ${selectedEnvironment}`,
        `- Validated source commit: \`${validatedSha}\``,
        '- Migration status before: not queried',
        '- Applied migration identifiers: none; no migration command executed',
        '- Migration status after: not queried',
        '- TLS verification: not checked',
        '- Database identity verification: not checked',
        '- Final result: **blocked before migration credentials were used**',
        '',
    ].join('\n')
}

export const writePreflightFailureReport = (environment = process.env) => {
    const report = formatPreflightFailureReport({
        environment: environment['DEPLOYMENT_ENV'],
        sourceSha: environment['DEPLOYMENT_SOURCE_SHA'],
    })
    const summaryPath = environment['GITHUB_STEP_SUMMARY']
    if (summaryPath) {
        appendFileSync(summaryPath, report, { encoding: 'utf8', mode: 0o600 })
    } else {
        console.log(report)
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    writePreflightFailureReport()
}
