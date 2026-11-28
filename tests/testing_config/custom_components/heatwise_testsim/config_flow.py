"""Minimal config flow so HA accepts config entries of the simulation integration."""

from homeassistant.config_entries import ConfigFlow

from .const import DOMAIN


class SimConfigFlow(ConfigFlow, domain=DOMAIN):
    """Never used interactively; entries are created with MockConfigEntry."""

    VERSION = 1
