import { randomUUID } from 'node:crypto'
import ICAL from 'ical.js'
import { UserError } from './errors.js'
import { addDays, isDay, localDay, localIso, localZone, now, setTime, toLocalDate, utcStamp } from './time.js'

const CONTENT_TYPE = 'text/calendar; charset=utf-8'
const MAX_OCCURRENCES_SCANNED = 20_000
const MAX_DESCRIPTION_CHARS = 2_000
const PRIORITIES = { high: 1, normal: 5, low: 9 }

const address = (property) => String(property.getFirstValue()).replace(/^mailto:/i, '').toLowerCase()
const components = (data, name) => new ICAL.Component(ICAL.parse(data)).getAllSubcomponents(name)
const isOverride = (component) => component.hasProperty('recurrence-id')
const isSeries = (component) => component.hasProperty('rrule') || component.hasProperty('rdate')
const master = (list) => list.find((component) => !isOverride(component)) ?? list[0]

function describePriority(value) {
  if (!value) return null
  if (value < 5) return 'high'
  return value === 5 ? 'normal' : 'low'
}

function* occurrences(data, from, to) {
  const list = components(data, 'vevent')
  const overrides = list.filter(isOverride)
  const replaced = new Set(overrides.map((component) => `${component.getFirstPropertyValue('uid')} ${component.getFirstPropertyValue('recurrence-id').toUnixTime()}`))
  const overlaps = (start, end) => start < to && (end > from || (+start === +end && start >= from))

  for (const component of list) {
    const event = new ICAL.Event(component, { strictExceptions: true })
    if (isOverride(component) || !event.isRecurring()) {
      if (overlaps(event.startDate.toJSDate(), event.endDate.toJSDate())) yield { component, start: event.startDate, end: event.endDate }
      continue
    }
    const iterator = event.iterator()
    for (let scanned = 0; scanned < MAX_OCCURRENCES_SCANNED; scanned++) {
      const next = iterator.next()
      if (!next || next.toJSDate() >= to) break
      if (replaced.has(`${event.uid} ${next.toUnixTime()}`)) continue
      const { startDate: start, endDate: end } = event.getOccurrenceDetails(next)
      if (overlaps(start.toJSDate(), end.toJSDate())) yield { component, start, end }
    }
  }
}

function describeTimes(start, end) {
  if (!start.isDate) return { start: localIso(start.toJSDate()), end: localIso(end.toJSDate()) }
  const firstDay = localDay(start.toJSDate())
  const lastDay = addDays(localDay(end.toJSDate()), -1)
  return { all_day: true, start: firstDay, end: lastDay < firstDay ? firstDay : lastDay }
}

function setText(component, name, value) {
  if (value === undefined) return
  if (value === '') component.removeAllProperties(name)
  else component.updatePropertyWithValue(name, value)
}

function touch(component) {
  component.updatePropertyWithValue('dtstamp', now())
  component.updatePropertyWithValue('last-modified', now())
  component.updatePropertyWithValue('sequence', (component.getFirstPropertyValue('sequence') ?? 0) + 1)
}

function newItem(name) {
  const calendar = new ICAL.Component('vcalendar')
  calendar.addPropertyWithValue('version', '2.0')
  calendar.addPropertyWithValue('prodid', '-//zimbra-mcp-claude-desktop//EN')
  const component = new ICAL.Component(name)
  calendar.addSubcomponent(component)
  const uid = randomUUID()
  component.addPropertyWithValue('uid', uid)
  component.addPropertyWithValue('dtstamp', now())
  return { calendar, component, uid }
}

function setSchedule(component, start, end) {
  if (end && isDay(start) !== isDay(end)) throw new UserError('Use a date for both the start and the end, or a date and time for both.')
  if (end && toLocalDate(end) < toLocalDate(start)) throw new UserError('The end is before the start.')
  component.removeAllProperties('duration')
  setTime(component, 'dtstart', start)
  if (isDay(start)) {
    setTime(component, 'dtend', addDays(end ?? start, 1))
  } else {
    setTime(component, 'dtend', end ?? localIso(new Date(toLocalDate(start).getTime() + 3_600_000)).slice(0, 16))
  }
}

export class Calendar {
  #dav
  #email
  #allowInvitations

  constructor(dav, { email, allowInvitations }) {
    this.#dav = dav
    this.#email = email.toLowerCase()
    this.#allowInvitations = allowInvitations
  }

  async #collections(component) {
    const collections = await this.#dav.collections('calendar')
    return collections.filter((item) => !item.components.length || item.components.includes(component))
  }

  async #pick(component, id, preferred) {
    const collections = await this.#collections(component)
    const found = id ? collections.find((item) => item.id === id) : collections.find((item) => item.id === preferred) ?? collections[0]
    if (!found) throw new UserError(`No such list. Available: ${collections.map((item) => item.id).join(', ') || 'none'}`)
    return found
  }

  async lists() {
    const collections = await this.#dav.collections('calendar')
    return collections.map(({ id, name, components: kinds }) => ({ id, name, holds: kinds.length ? kinds.filter((kind) => kind === 'VEVENT' || kind === 'VTODO').map((kind) => (kind === 'VEVENT' ? 'events' : 'tasks')) : ['events', 'tasks'] }))
  }

  async #query(component, id, range) {
    const lists = id ? [await this.#pick(component, id)] : await this.#collections(component)
    const results = await Promise.allSettled(lists.map(async (list) => (await this.#dav.calendarQuery(list.id, component, range)).map((item) => ({ ...item, list }))))
    if (results.length && results.every((result) => result.status === 'rejected')) throw results[0].reason
    return {
      items: results.flatMap((result) => result.value ?? []),
      unavailable: lists.filter((_, index) => results[index].status === 'rejected').map((list) => list.id),
    }
  }

  async events({ from, to, calendar, text, limit }) {
    const start = toLocalDate(from)
    const end = toLocalDate(addDays(to, 1))
    if (end <= start) throw new UserError('The last day is before the first day.')
    const { items, unavailable } = await this.#query('VEVENT', calendar, { start: utcStamp(start), end: utcStamp(end) })
    const unreadable = []
    const found = items.flatMap((item) => {
      try {
        return [...occurrences(item.data, start, end)].map((occurrence) => ({ ...occurrence, item }))
      } catch {
        unreadable.push(item.id)
        return []
      }
    })
    const needle = text?.toLowerCase()
    const events = found.map(({ component, start: begins, end: ends, item }) => {
      const value = (name) => component.getFirstPropertyValue(name)
      const description = value('description') ?? ''
      return {
        id: item.id,
        calendar: item.list.name,
        title: value('summary') ?? '(no title)',
        ...describeTimes(begins, ends),
        location: value('location') || undefined,
        description: description.slice(0, MAX_DESCRIPTION_CHARS) || undefined,
        status: value('status')?.toLowerCase(),
        repeats: isSeries(component) || isOverride(component) || undefined,
        attendees: component.getAllProperties('attendee').map((property) => ({ email: address(property), answer: property.getParameter('partstat')?.toLowerCase() })),
        sortKey: begins.toUnixTime(),
      }
    })
      .filter((event) => !needle || [event.title, event.location, event.description].some((field) => field?.toLowerCase().includes(needle)))
      .sort((a, b) => a.sortKey - b.sortKey)
      .map(({ sortKey, ...event }) => event)
    return { timezone: localZone(), total: events.length, events: events.slice(0, limit), unavailable, unreadable }
  }

  async createEvent({ title, start, end, calendar, location, description, reminder_minutes: reminder, repeat, repeat_until: until, attendees = [] }) {
    const list = await this.#pick('VEVENT', calendar, 'Calendar')
    const { calendar: file, component, uid } = newItem('vevent')
    setText(component, 'summary', title)
    setText(component, 'location', location)
    setText(component, 'description', description)
    setSchedule(component, start, end)
    if (until && !repeat) throw new UserError('An end of repetition needs a repetition.')
    if (repeat) {
      const rule = { freq: repeat.toUpperCase() }
      if (until) {
        if (until < start.slice(0, 10)) throw new UserError('The repetition ends before the event starts.')
        rule.until = isDay(start) ? ICAL.Time.fromDateString(until) : ICAL.Time.fromJSDate(new Date(toLocalDate(addDays(until, 1)).getTime() - 1_000), true)
      }
      component.addPropertyWithValue('rrule', ICAL.Recur.fromData(rule))
    }
    if (reminder !== undefined) {
      const alarm = new ICAL.Component('valarm')
      alarm.addPropertyWithValue('action', 'DISPLAY')
      alarm.addPropertyWithValue('description', title)
      alarm.addPropertyWithValue('trigger', ICAL.Duration.fromSeconds(-60 * reminder))
      component.addSubcomponent(alarm)
    }
    const { invited } = this.#changeAttendees([component], attendees, [])
    const id = `${list.id}/${uid}.ics`
    await this.#dav.create(id, CONTENT_TYPE, file.toString())
    return { id, calendar: list.name, title, start, end, repeat, invited }
  }

  #changeAttendees(list, added, removed) {
    const toAdd = [...new Set(added.map((email) => email.toLowerCase()))].filter((email) => email !== this.#email)
    const toRemove = new Set(removed.map((email) => email.toLowerCase()))
    const both = toAdd.find((email) => toRemove.has(email))
    if (both) throw new UserError(`${both} cannot be both added and removed.`)
    const current = new Set(list.flatMap((component) => component.getAllProperties('attendee')).map(address))
    const missing = [...toRemove].filter((email) => !current.has(email))
    if (missing.length) throw new UserError(`Not invited to this event: ${missing.join(', ')}. Nothing was changed.`)

    for (const component of list) {
      const attendees = component.getAllProperties('attendee')
      for (const property of attendees) {
        if (toRemove.has(address(property))) component.removeProperty(property)
      }
      const present = new Set(attendees.map(address))
      const newcomers = toAdd.filter((email) => !present.has(email))
      if (newcomers.length && !component.hasProperty('organizer')) component.addPropertyWithValue('organizer', `mailto:${this.#email}`)
      for (const email of newcomers) {
        const property = new ICAL.Property('attendee', component)
        property.setValue(`mailto:${email}`)
        property.setParameter('partstat', 'NEEDS-ACTION')
        property.setParameter('role', 'REQ-PARTICIPANT')
        property.setParameter('rsvp', 'TRUE')
        component.addProperty(property)
      }
    }
    return { invited: toAdd.filter((email) => !current.has(email)), uninvited: [...toRemove] }
  }

  async #open(id, name) {
    if (!id.endsWith('.ics')) throw new UserError(`Invalid id: ${id}`)
    const { data, etag } = await this.#dav.read(id)
    const file = new ICAL.Component(ICAL.parse(data))
    const list = file.getAllSubcomponents(name)
    if (!list.length) throw new UserError(`This id is not ${name === 'vevent' ? 'an event' : 'a task'}.`)
    return { file, list, main: master(list), etag }
  }

  #requireQuietChange(list) {
    const others = list.flatMap((component) => component.getAllProperties('attendee')).map(address).filter((email) => email !== this.#email)
    if (others.length && !this.#allowInvitations) {
      throw new UserError('This is a meeting with other people: Zimbra would email them about the change. Nothing was changed. Make the change in your calendar app, or turn on "Allow calendar invitations" in the extension settings.')
    }
  }

  async updateEvent({ id, title, start, end, location, description, add_attendees: added = [], remove_attendees: removed = [] }) {
    const { file, list, main, etag } = await this.#open(id, 'vevent')
    const organizer = main.getFirstProperty('organizer')
    if (organizer && address(organizer) !== this.#email) throw new UserError('This meeting was organized by someone else, so only they can change it. Nothing was changed.')
    this.#requireQuietChange(list)
    if (start || end) {
      if (list.some((component) => isSeries(component) || isOverride(component))) {
        throw new UserError('Changing the time of a repeating event is not supported. Nothing was changed. Do it in your calendar app.')
      }
      const event = new ICAL.Event(main)
      const current = describeTimes(event.startDate, event.endDate)
      const plain = (value) => value.slice(0, 16)
      const newStart = start ?? plain(current.start)
      const lasts = event.endDate.toJSDate() - event.startDate.toJSDate()
      const movedEnd = isDay(newStart)
        ? addDays(newStart, current.all_day ? Math.round(lasts / 86_400_000) - 1 : 0)
        : localIso(new Date(toLocalDate(newStart).getTime() + (current.all_day ? 3_600_000 : lasts))).slice(0, 16)
      setSchedule(main, newStart, end ?? movedEnd)
    }
    setText(main, 'summary', title)
    setText(main, 'location', location)
    setText(main, 'description', description)
    const { invited, uninvited } = this.#changeAttendees(list, added, removed)
    for (const component of added.length || removed.length ? list : [main]) touch(component)
    await this.#dav.replace(id, CONTENT_TYPE, file.toString(), etag)
    const event = new ICAL.Event(main)
    return { id, title: event.summary, ...describeTimes(event.startDate, event.endDate), whole_series: isSeries(main) || undefined, invited, uninvited }
  }

  async tasks({ list: id, include_completed: includeCompleted, limit }) {
    const { items, unavailable } = await this.#query('VTODO', id)
    const unreadable = []
    const tasks = items.flatMap((item) => {
      try {
        return [this.#describeTask(master(components(item.data, 'vtodo')), item)]
      } catch {
        unreadable.push(item.id)
        return []
      }
    })
      .filter((task) => includeCompleted || !task.completed)
      .sort((a, b) => (a.due ?? '9999').localeCompare(b.due ?? '9999'))
    return { total: tasks.length, tasks: tasks.slice(0, limit), unavailable, unreadable }
  }

  #describeTask(component, { id, list }) {
    const value = (name) => component.getFirstPropertyValue(name)
    const due = value('due')
    return {
      id,
      list: list?.name,
      title: value('summary') ?? '(no title)',
      due: due ? (due.isDate ? localDay(due.toJSDate()) : localIso(due.toJSDate())) : null,
      priority: describePriority(value('priority')),
      completed: value('status') === 'COMPLETED',
      description: (value('description') ?? '').slice(0, MAX_DESCRIPTION_CHARS) || undefined,
    }
  }

  #applyTask(component, { title, due, priority, description, completed }) {
    setText(component, 'summary', title)
    setText(component, 'description', description)
    if (due === '') component.removeAllProperties('due')
    else if (due) {
      component.removeAllProperties('duration')
      const start = component.getFirstPropertyValue('dtstart')
      if (start && localDay(start.toJSDate()) >= due) component.removeAllProperties('dtstart')
      setTime(component, 'due', due)
    }
    if (priority) component.updatePropertyWithValue('priority', PRIORITIES[priority])
    if (completed === undefined) return
    component.updatePropertyWithValue('status', completed ? 'COMPLETED' : 'NEEDS-ACTION')
    component.updatePropertyWithValue('percent-complete', completed ? 100 : 0)
    component.removeAllProperties('completed')
    if (completed) component.addPropertyWithValue('completed', now())
  }

  async createTask({ list: id, ...input }) {
    const list = await this.#pick('VTODO', id, 'Tasks')
    const { calendar: file, component, uid } = newItem('vtodo')
    this.#applyTask(component, { completed: false, ...input })
    const taskId = `${list.id}/${uid}.ics`
    await this.#dav.create(taskId, CONTENT_TYPE, file.toString())
    return this.#describeTask(component, { id: taskId, list })
  }

  async updateTask({ id, ...input }) {
    const { file, list, main, etag } = await this.#open(id, 'vtodo')
    this.#requireQuietChange(list)
    this.#applyTask(main, input)
    touch(main)
    await this.#dav.replace(id, CONTENT_TYPE, file.toString(), etag)
    return this.#describeTask(main, { id })
  }

  async trash({ id, whole_series: wholeSeries }) {
    const { data, etag } = await this.#dav.read(id)
    const list = ['vevent', 'vtodo'].flatMap((name) => components(data, name))
    this.#requireQuietChange(list)
    if (list.some((component) => isSeries(component) || isOverride(component)) && !wholeSeries) {
      throw new UserError('This item repeats: every occurrence would be deleted. Nothing was deleted. Ask the user, then set whole_series to true.')
    }
    await this.#dav.remove(id, etag)
    return { id, title: master(list)?.getFirstPropertyValue('summary') ?? '(no title)' }
  }
}
