#!/usr/bin/env node

import { readFile } from 'node:fs/promises'

const [, , reportPath, exceptionsPath, environment, expectedImageId] = process.argv

if (!reportPath || !exceptionsPath || !environment || !expectedImageId) {
    console.error(
        'Usage: enforce-trivy-gate.mjs <report.json> <exceptions.json> <environment> <image-id>',
    )
    process.exit(2)
}

if (environment !== 'staging' && environment !== 'main') {
    throw new Error(`Unsupported deployment environment: ${environment}`)
}

const report = JSON.parse(await readFile(reportPath, 'utf8'))
const exceptions = JSON.parse(await readFile(exceptionsPath, 'utf8'))

if (
    !report ||
    typeof report !== 'object' ||
    !Number.isInteger(report.SchemaVersion) ||
    report.SchemaVersion < 1 ||
    !report.Metadata ||
    typeof report.Metadata !== 'object' ||
    typeof report.Metadata.ImageID !== 'string' ||
    report.Metadata.ImageID.trim() === '' ||
    !Array.isArray(report.Results) ||
    report.Results.length === 0
) {
    throw new Error('Trivy report is incomplete or has no scan results')
}
if (report.Metadata.ImageID !== expectedImageId) {
    throw new Error(
        `Trivy report image ID ${report.Metadata.ImageID} does not match built image ID ${expectedImageId}`,
    )
}

for (const result of report.Results) {
    if (
        !result ||
        typeof result !== 'object' ||
        typeof result.Target !== 'string' ||
        result.Target.trim() === '' ||
        !Array.isArray(result.Packages) ||
        (result.Vulnerabilities !== undefined && !Array.isArray(result.Vulnerabilities))
    ) {
        throw new Error('Trivy report contains an incomplete scan result')
    }

    for (const vulnerability of result.Vulnerabilities ?? []) {
        if (
            !vulnerability ||
            typeof vulnerability !== 'object' ||
            ['VulnerabilityID', 'PkgName', 'InstalledVersion', 'Severity'].some(
                (field) =>
                    typeof vulnerability[field] !== 'string' || vulnerability[field].trim() === '',
            )
        ) {
            throw new Error('Trivy report contains an incomplete vulnerability')
        }
    }
}

if (!Array.isArray(exceptions)) {
    throw new Error('Trivy exceptions must be a JSON array')
}

const findings = (report.Results ?? []).flatMap((result) =>
    (result.Vulnerabilities ?? [])
        .filter(({ Severity }) => Severity === 'HIGH' || Severity === 'CRITICAL')
        .map((vulnerability) => ({
            id: vulnerability.VulnerabilityID,
            package: vulnerability.PkgName,
            installedVersion: vulnerability.InstalledVersion,
            severity: vulnerability.Severity,
            target: result.Target,
        })),
)

const now = Date.now()
const activeExceptions = new Map()

for (const exception of exceptions) {
    const requiredFields = [
        'id',
        'package',
        'installedVersion',
        'severity',
        'advisoryUrl',
        'owner',
        'approvedBy',
        'approvedAt',
        'reviewDate',
        'expiresAt',
        'justification',
        'environment',
    ]
    for (const field of requiredFields) {
        if (typeof exception[field] !== 'string' || exception[field].trim() === '') {
            throw new Error(`Trivy exception is missing required field: ${field}`)
        }
    }

    const approvedAt = Date.parse(exception.approvedAt)
    const reviewDate = Date.parse(exception.reviewDate)
    const expiresAt = Date.parse(exception.expiresAt)
    if ([approvedAt, reviewDate, expiresAt].some(Number.isNaN)) {
        throw new Error(`Trivy exception has an invalid date: ${exception.id}`)
    }
    if (approvedAt > now || reviewDate > now) {
        throw new Error(
            `Trivy exception contains a future approval or review date: ${exception.id}`,
        )
    }
    if (exception.severity !== 'HIGH' && exception.severity !== 'CRITICAL') {
        throw new Error(`Trivy exception has an invalid severity: ${exception.id}`)
    }
    if (exception.environment !== 'staging') {
        throw new Error(`Trivy exceptions are restricted to staging: ${exception.id}`)
    }
    if (exception.environment !== environment) {
        throw new Error(
            `Trivy exception environment ${exception.environment} does not match ${environment}: ${exception.id}`,
        )
    }
    if (expiresAt <= approvedAt || expiresAt - approvedAt > 30 * 24 * 60 * 60 * 1000) {
        throw new Error(`Trivy exception exceeds the maximum 30-day duration: ${exception.id}`)
    }
    if (reviewDate > expiresAt) {
        throw new Error(`Trivy exception review date is after expiry: ${exception.id}`)
    }
    if (reviewDate < approvedAt) {
        throw new Error(`Trivy exception review date is before approval: ${exception.id}`)
    }
    if (expiresAt <= now) {
        throw new Error(`Trivy exception has expired: ${exception.id}`)
    }

    const key = `${exception.id}:${exception.package}:${exception.installedVersion}:${exception.severity}`
    if (activeExceptions.has(key)) {
        throw new Error(`Duplicate active Trivy exception: ${key}`)
    }
    activeExceptions.set(key, exception)
}

const unmatchedFindings = findings.filter((finding) => {
    const key = `${finding.id}:${finding.package}:${finding.installedVersion}:${finding.severity}`
    return !activeExceptions.has(key)
})

if (unmatchedFindings.length > 0) {
    console.error('Unapproved HIGH or CRITICAL Trivy findings:')
    console.error(JSON.stringify(unmatchedFindings, null, 2))
    process.exit(1)
}

for (const finding of findings) {
    const key = `${finding.id}:${finding.package}:${finding.installedVersion}:${finding.severity}`
    const exception = activeExceptions.get(key)
    if (exception) {
        console.warn(
            `Approved temporary Trivy exception: ${key}; expires ${exception.expiresAt}; owner ${exception.owner}`,
        )
    }
}

console.log(`Trivy gate passed for ${findings.length} HIGH/CRITICAL finding(s).`)
