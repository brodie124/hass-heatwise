"""Heatwise control engine (docs/09-control-logic.md).

The foundation package (p1) defines only the shared types and ``typing.Protocol``
interfaces in :mod:`custom_components.heatwise.engine.types`. The implementations
(schedule lookup, target engine, override API, zone writer, lease, classifier,
reconciliation, coordinator) are added by later packages in separate modules.
"""
