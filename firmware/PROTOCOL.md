# HX711 MSP extension

Enable `ENABLE_HX711=1` to add the read-only MSP v2 command `MSP2_SENSOR_HX711 = 0x3013`. Earlier builds use `USE_HX711`. With HX711 support disabled, the flight controller reports the command as unsupported.

The request payload is empty. The current response is 17 bytes, little endian.

| Offset | Type | Field    | Units / meaning                                                |
| -----: | ---- | -------- | -------------------------------------------------------------- |
|      0 | u8   | flags    | bit 0 configured only                                          |
|      1 | i32  | raw      | sign-extended 24-bit ADC count                                 |
|      5 | u32  | sequence | increments once per completed conversion; wraps                |
|      9 | u32  | age      | milliseconds since acquisition; UINT32_MAX before first sample |
|     13 | u32  | time     | acquisition timestamp from micros(); wraps                     |

The reply carries only the `configured` flag; clients derive the rest. Fresh means `sequence > 0 && age <= 250` ms. Saturated means raw is -8388608 or 8388607. A saturated sample may also be fresh; clients must reject saturated values for thrust/calibration. Configured only indicates GPIO initialization succeeded, not that a load cell is producing conversions. Timestamp and sequence belong to HX711 readings, not battery measurements. Sensor RATE remains a hardware choice (10/80 samples/s).

Earlier HX711 builds reply with 18 bytes. Byte 0 is wire version `1`, byte 1 carries configured, fresh and saturated in bits 0–2, and the four numeric fields start at offsets 2, 6, 10 and 14. Betabench accepts both layouts on `0x3013` and checks the legacy status bits when deciding whether to use a sample.

Example response payload:

```text
01 e6 5b ff ff 63 00 00 00 0a 00 00 00 39 30 00 00
```

Configured, raw -42010, sequence 99, age 10 ms, FC timestamp 12345 µs. With browser offset -10 and counts/gram -420, this is +100 g. Request frame (including MSPv2 CRC):

```text
24 58 3c 00 13 30 00 00 4a
```

The web app keeps fixed grams in logged measurements and calculates `(raw - offset) / countsPerGram` only for fresh, configured, nonsaturated readings and valid calibration. Browser captures use unique sequences to avoid treating repeated serial reads as independent sensor samples. Tare/calibration/save are local operations after standard MSP confirms disarmed/stopped motors. Save stores and verifies calibration in IndexedDB, keyed by the normal MSP UID response.

Normal motor/electrical operations use standard MSP_SET_MOTOR, MSP_MOTOR, MSP_ARMING_DISABLE, MSP_STATUS, MSP_BATTERY_STATE and optional MSP_MOTOR_TELEMETRY. There is no firmware-side motor-command watchdog in this feature. The old prototype 0x30F0–0x30F7 bench interface is incompatible and has been removed; install the HX711-only firmware when using this UI.
