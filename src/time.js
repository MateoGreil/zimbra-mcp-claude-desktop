import { tzlib_get_ical_block as getTimezoneBlock } from 'timezones-ical-library'
import ICAL from 'ical.js'
import { UserError } from './errors.js'

export const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone

const pad = (value) => String(value).padStart(2, '0')
export const localDay = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`

export function localIso(date) {
  const offset = -date.getTimezoneOffset()
  const sign = offset < 0 ? '-' : '+'
  return `${localDay(date)}T${pad(date.getHours())}:${pad(date.getMinutes())}${sign}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`
}

export const utcStamp = (date) => date.toISOString().replace(/[-:]|\.\d{3}/g, '')
export const now = () => ICAL.Time.fromJSDate(new Date(), true)

export const isDay = (value) => value.length === 10

export function toLocalDate(value) {
  const date = new Date(isDay(value) ? `${value}T00:00` : value)
  if (Number.isNaN(date.getTime()) || localDay(date) !== value.slice(0, 10)) throw new UserError(`${value} is not a valid date.`)
  return date
}

export function addDays(day, count) {
  const date = toLocalDate(day)
  date.setDate(date.getDate() + count)
  return localDay(date)
}

export function setTime(component, name, value) {
  component.removeAllProperties(name)
  const property = new ICAL.Property(name, component)
  if (isDay(value)) {
    toLocalDate(value)
    property.setValue(ICAL.Time.fromDateString(value))
  } else {
    const date = toLocalDate(value)
    const zone = localZone()
    if (ensureTimezone(component.parent, zone)) {
      property.setValue(ICAL.Time.fromDateTimeString(`${value}:00`))
      property.setParameter('tzid', zone)
    } else {
      property.setValue(ICAL.Time.fromJSDate(date, true))
    }
  }
  component.addProperty(property)
}

function ensureTimezone(calendar, zone) {
  if (calendar.getAllSubcomponents('vtimezone').some((item) => item.getFirstPropertyValue('tzid') === zone)) return true
  const block = [getTimezoneBlock(zone)].flat()[0]
  if (!block) return false
  calendar.addSubcomponent(new ICAL.Component(ICAL.parse(block)))
  return true
}
