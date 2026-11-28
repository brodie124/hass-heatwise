"""Reusable test harness for Heatwise (later packages: import from here).

Import everything from ``tests.harness`` and use the fixtures from
``tests/conftest.py``. Nothing in this package is shipped.

Simulated climate zones
-----------------------
A test-only custom integration, ``custom_components/heatwise_testsim`` (under
``tests/testing_config``), provides real ``climate`` entities, so the entity, device
and area registries, ``min_temp``/``max_temp``/``target_temp_step`` and HA's service
validation are all real. Use the ``sim`` fixture (a :class:`SimHeating`)::

    async def test_x(hass, sim):
        living = await sim.async_create_area("Living room")
        zone = await sim.async_add_zone("Living TRV", area_id=living)   # area via device
        zones = await sim.async_add_zones(3, prefix="Bed TRV")          # no area
        loose = await sim.async_add_zone("Loose", with_device=False)    # no device/area
        solo = await sim.async_add_zone("Solo", area_id=living, with_device=False,
                                        area_on="entity")               # area on entity

``SimHeating``
    ``async_add_zone(name=None, *, area_id=None, with_device=True, area_on="device",
    **options)``, ``async_add_zones(count, prefix=..., **same_options)``,
    ``async_create_area(name) -> area_id``, ``calls`` (all calls, arrival order),
    ``clear_calls()``, ``zones`` / ``zone(entity_id)``.
    Zone ``options`` (Tado-HomeKit-like defaults in brackets): ``hvac_modes``
    [heat, off], ``min_temp`` [5], ``max_temp`` [25], ``target_temp_step`` [0.5; None =
    not reported], ``initial_hvac_mode`` [heat], ``initial_target`` [18.0],
    ``initial_current_temperature`` [19.0], ``manufacturer`` ["tado°"], ``model``,
    ``apply`` [``Apply.IMMEDIATE``], ``apply_delay``, ``off_revert_delay`` [None],
    ``unique_id``. The entity's platform is ``heatwise_testsim`` (not
    ``homekit_controller``): set a room zone's ``profile`` explicitly in tests.

``SimZone``
    Read: ``entity_id``, ``state``, ``hvac_mode``, ``target``, ``current_temperature``,
    ``available``, ``calls`` / ``calls_of("set_temperature" | "set_hvac_mode")``,
    ``last_call_context``. Every call is a :class:`ZoneCall` ``(entity_id, service,
    data, context, at)``; ``context`` is the ``Context`` the caller used.
    Apply policy: ``set_apply(Apply.IMMEDIATE | DELAYED | NEVER, delay=0.0)``.
    IMMEDIATE writes the state inside the service call with the caller's context (the
    HomeKit optimistic echo); DELAYED writes it ``delay`` s later (fire it with
    ``async_fire_time_changed``) with the same context; NEVER only records the call
    (verification failures).
    ``off_revert_delay`` simulates Tado's P12: a setpoint written while Off flips back to
    Off after that delay with a fresh context.
    ``fail_next_calls(count=1, exc=None)`` makes the next service calls raise.
    External changes: ``external_change(hvac_mode=None, target=None,
    current_temperature=None, context=None, user_id=None, parent_id=None)``: no context
    arguments = a device-originated change with a fresh, user-less context; ``user_id`` /
    ``parent_id`` = another HA user / automation; pass ``context=zone.last_call_context``
    to model the 5-second context window. Returns the context used.
    ``set_current_temperature(value)`` (reading only), ``set_available(bool)``.

Time
----
``FakeClock`` implements ``engine.types.Clock``: ``now()``, ``time_zone``,
``to_local()``, ``advance(minutes=5)``, ``set(dt)``. Fixture ``clock``.

Heatwise data and setup
-----------------------
``seed_data()``, ``make_room()``, ``make_schedule()``, ``add_room(data, name,
[entity_ids], profile=..., **room_overrides)`` (inserts a valid room + schedule),
``default_days()``, ``store_envelope()``, ``make_entry()``, ``async_setup_heatwise(
hass, hass_storage=..., data=..., entry=...)`` (stubs the manifest dependencies that are
not installed in tests, preloads ``data`` and sets the entry up). Fixtures:
``setup_heatwise``, ``heatwise_entry`` (set up, first-run Store), ``hass_storage`` (HA's
in-memory ``.storage``; key ``heatwise``).

Write path (package p5)
----------------
``tests.harness.write_path`` (import from that module, not re-exported here) holds the
fakes of p4's Protocols, ``HassClock``, ``async_advance`` and ``async_make_write_env``
(a room of simulated zones with writer, lease, classifier and reconciler wired up).

Conventions: ``hass_config_dir`` is a per-test temporary directory (so tests may create
real ``.storage/heatwise.corrupt.*`` files); HA's time helpers (``freezer``,
``async_fire_time_changed``) work as usual.
"""

from custom_components.heatwise_testsim.sim import (
    Apply,
    SimClimateEntity,
    SimHeating,
    SimZone,
    ZoneCall,
)

from .clock import FakeClock
from .heatwise import (
    MANIFEST_VERSION,
    NOW_ISO,
    STUBBED_DEPENDENCIES,
    TEST_VERSION,
    add_room,
    async_setup_heatwise,
    default_days,
    make_entry,
    make_room,
    make_schedule,
    new_uuid,
    seed_data,
    store_envelope,
    stub_heatwise_dependencies,
)

__all__ = [
    "MANIFEST_VERSION",
    "NOW_ISO",
    "STUBBED_DEPENDENCIES",
    "TEST_VERSION",
    "Apply",
    "FakeClock",
    "SimClimateEntity",
    "SimHeating",
    "SimZone",
    "ZoneCall",
    "add_room",
    "async_setup_heatwise",
    "default_days",
    "make_entry",
    "make_room",
    "make_schedule",
    "new_uuid",
    "seed_data",
    "store_envelope",
    "stub_heatwise_dependencies",
]
