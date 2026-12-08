import type { DatePrecision, LivingStatus, ParsedPartialDate } from '../types/genealogy'

function pad2(value: number): string {
    return String(value).padStart(2, '0')
}

function isValidMonth(month: number): boolean {
    return Number.isInteger(month) && month >= 1 && month <= 12
}

function isValidDay(year: number, month: number, day: number): boolean {
    if (!Number.isInteger(day) || day < 1 || day > 31) return false
    const date = new Date(Date.UTC(year, month - 1, day))
    return (
        date.getUTCFullYear() === year &&
        date.getUTCMonth() === month - 1 &&
        date.getUTCDate() === day
    )
}

export function parsePartialDate(raw: string | null | undefined): ParsedPartialDate {
    const trimmed = raw?.trim() ?? ''
    if (!trimmed) {
        return { date: null, precision: 'unknown', year: null }
    }

    // ISO full date: YYYY-MM-DD
    const isoDay = trimmed.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/)
    if (isoDay) {
        const year = Number(isoDay[1])
        const month = Number(isoDay[2])
        const day = Number(isoDay[3])
        if (isValidMonth(month) && isValidDay(year, month, day)) {
            return {
                date: `${year}-${pad2(month)}-${pad2(day)}`,
                precision: 'day',
                year,
            }
        }
    }

    // ISO year-month: YYYY-MM
    const isoMonth = trimmed.match(/^(\d{4})-(\d{1,2})$/)
    if (isoMonth) {
        const year = Number(isoMonth[1])
        const month = Number(isoMonth[2])
        if (isValidMonth(month)) {
            return {
                date: `${year}-${pad2(month)}`,
                precision: 'month',
                year,
            }
        }
    }

    // US slash full date: M/D/YYYY or MM/DD/YYYY
    const usDay = trimmed.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/)
    if (usDay) {
        const month = Number(usDay[1])
        const day = Number(usDay[2])
        const year = Number(usDay[3])
        if (isValidMonth(month) && isValidDay(year, month, day)) {
            return {
                date: `${year}-${pad2(month)}-${pad2(day)}`,
                precision: 'day',
                year,
            }
        }
    }

    // US slash month-year: M/YYYY or MM/YYYY
    const usMonth = trimmed.match(/^(\d{1,2})\/(\d{4})$/)
    if (usMonth) {
        const month = Number(usMonth[1])
        const year = Number(usMonth[2])
        if (isValidMonth(month)) {
            return {
                date: `${year}-${pad2(month)}`,
                precision: 'month',
                year,
            }
        }
    }

    // Year only: YYYY
    const yearOnly = trimmed.match(/^(\d{4})$/)
    if (yearOnly) {
        const year = Number(yearOnly[1])
        return {
            date: String(year),
            precision: 'year',
            year,
        }
    }

    // Approximate / circa year: abt 1885, about 1885, c. 1885, ca. 1885, ~1885
    const circa = trimmed.match(/^(?:abt\.?|about|ca?\.?|circa|~)\s*(\d{4})$/i)
    if (circa) {
        const year = Number(circa[1])
        return {
            date: `abt ${year}`,
            precision: 'circa',
            year,
        }
    }

    return { date: null, precision: 'unknown', year: null }
}

export function inferLivingStatus(
    birthYear: number | null,
    deathYear: number | null,
    referenceYear = new Date().getUTCFullYear(),
): LivingStatus {
    if (deathYear !== null) return 'deceased'
    if (birthYear !== null && referenceYear - birthYear >= 115) return 'deceased'
    if (birthYear !== null) return 'living'
    return 'unknown'
}

export function formatPrecisionLabel(precision: DatePrecision): string {
    switch (precision) {
        case 'day':
            return 'Exact date'
        case 'month':
            return 'Month & year'
        case 'year':
            return 'Year only'
        case 'circa':
            return 'Approximate'
        default:
            return 'Unknown'
    }
}
