# Home Assistant

Suco does not have these abilities built in. Add them first:

```sh
suco add home-assistant
```

Four abilities work with the devices of a home that uses [Home Assistant](https://www.home-assistant.io):

| Ability                        | What it does                                                             |
| ------------------------------ | ------------------------------------------------------------------------ |
| `find-home-assistant-entities` | Lists lights, sensors and other devices with their state                 |
| `check-home-assistant`         | Says what is wrong: integrations, unavailable entities, repairs, updates |
| `read-home-assistant-history`  | Says when one entity changed, and to what                                |
| `run-home-assistant-action`    | Switches a light, starts an automation, opens a door, and so on          |

## What they need

- **The address of your Home Assistant.** Set `HOME_ASSISTANT_URL`, such as
  `http://homeassistant.local:8123`. Only you can set it, and not an agent, because the token goes there. It can have a
  path, such as `https://example.com/ha`.
- **The [secret](secrets.md) `HOME_ASSISTANT_TOKEN`.** It is a long-lived access token. You make it in Home
  Assistant, in your profile under **Security**.

Both can be in the file [`secrets.env`](secrets.md#set-a-secret).

**Outside of your own network, use `https`.** The token gives full control of your home, and with `http`, others on
the way can read it. This is also so if you take your computer to another network: a computer there can say
that it is `homeassistant.local`.

**The token can do all that its user can do.** So make a user for your agent in Home Assistant that is not an
administrator, and make the token there. All four abilities work with it. Only some actions need an
administrator, such as `automation.reload`.

## See what is there

```sh
suco run find-home-assistant-entities --input '{"domain":"light","state":"on"}'
```

Give `domain`, `area`, `state` or `words`, or more than one of them. `"attributes": true` also gives all else
that is known, such as the brightness of a light or the temperature that a thermostat is set to.

The state of an open door is `on` if it is a `binary_sensor`, and `open` if it is a `cover`.

**Where people are is private.** The entities of `person`, `device_tracker` and `zone` are not in the answer, unless
the input has one of these names as `domain`. The answer never has their place on a map. But your agent can still see
if somebody is at home:

- A group of people is a `group`, and its state says if one of them is at home.
- `read-home-assistant-history` also reads a `person`, a `device_tracker` or the address of a phone, if the input has its ID.
- The app of a phone has a sensor for its address. It is not in the answer, but it is if you gave it an ID without
  `geocoded_location`. If your agent must not see it, turn that sensor off in the app.

## See what is wrong

```sh
suco run check-home-assistant
```

If an integration does not work, its entities are often in `unavailable` too. An entity can also be there because its
device sleeps or has no power, such as a lamp with its switch off.

Each list has at most the first 100. `found` says how many there are, and `more` is `true` if the list was cut. If a
version of Home Assistant does not tell its integrations or its repairs, the list is `null`.

## See what happened

```sh
suco run read-home-assistant-history --input \
  '{"entity":"binary_sensor.front_door","from":"2026-12-25T22:00:00+01:00","to":"2026-12-26T07:00:00+01:00"}'
```

Home Assistant keeps this for 10 days, unless you changed that. If the states are numbers, you also get the
lowest and the highest of the whole time.

## Do something

```sh
suco run run-home-assistant-action --input \
  '{"action":"light.turn_on","entities":["light.kitchen"],"data":{"brightness_pct":40}}'
```

**An action can open a door or a lock, or turn off an alarm.** So the effect of this ability is `destroys`, and
your agent can ask you first.

- **A script, a scene or an automation can change other things** than the `entities` that you give, and the answer
  does not have them. The same is so for an action that takes no entities, such as `conversation.process`.
- For all other actions, `entities` has the ID of each entity. If one is not there, or if the action is not for its
  kind, nothing happens. For a group, the error names what is in it, so that you can give these. Each other way to
  choose entities in `data` is refused, such as areas, devices, `domains` and `entity_globs`.
- To start an automation, use `automation.trigger`. To load your changed files again, use `automation.reload`
  without `entities`.
- The error `HomeAssistantFailed` says that nothing has changed. After `ActionUncertain`, the action can have
  happened, or some steps of a script, so look at the entities before you try again.
- `after` is the state at most three seconds later. A garage door can need more time, so look again.
- Suco keeps the input in its [run history](history.md). Do not put the code of an alarm or a lock in
  `data`: set a default code in Home Assistant.
- An action that gives something has it in `response`, such as `weather.get_forecasts`, `calendar.get_events` and
  `todo.get_items`.
