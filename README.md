# Recording Level

Set the right recording level before you hit record. Recording Level listens to your tracks for a few seconds, tells you how far to turn your interface's preamp to reach the target without clipping, and sets each track's input trim for you. With an Apollo it also reads the preamp gain from UAD Console and shows it on a knob, with a yellow mark where it should go.

![Recording Level in LUNA: the Apollo preamp knob for the selected track, and a strip per track with its input, trim, preamp gain and live meter](.github/screenshots/recording-level.png)

### What it does

- **Measures each track's input** for 5 or 10 seconds while you play or sing as loud as you will on the take, using LUNA's own track meter.
- **Count-in before measuring** (3 s by default, 5 s or off): time to pick up your instrument or get to the mic. Input monitoring is already on, so you hear yourself while you get ready.
- **Tells you what to do with the preamp**: OK, raise or lower it by so many dB, or "it clips, lower it at least X dB". If nothing came in, it lists what to check (cable, input, 48V, Hi-Z jack…).
- **Sets the input trim automatically** after each measurement, so every track lands on the target (up to +12 dB). Clipping tracks are left alone: the trim can't fix clipping that happens in the preamp.
- **With an Apollo**: shows the preamp gain of the selected track on a knob and follows it live as you turn the hardware knob, with an arc to the yellow target mark ("Lower to 49 dB"). It also shows 48V, PAD, low cut and phase.
- Arm, input monitoring, solo and mute buttons on every strip, mirrored with LUNA.

### Targets

You can change the target after measuring: the advice, each strip's result and the knob's yellow mark are worked out again from what was measured, with no need to measure again.


| Target | Use |
|---|---|
| **Peaks at −12 dBFS** (default) | Safe headroom for most sources |
| Peaks at −10 / −6 dBFS | Hotter levels |
| Average at −18 dBFS (0 VU) / −20 dBFS | Level by average loudness; peaks are kept under −1 dBFS |

### How to use it

1. Open your session in LUNA and open **Recording Level** from **Add Ons > Windows**.
2. Put your headphones on and make sure **MEASURE** is on for the tracks you want to set.
3. Press **Measure**, wait for the count-in and play or sing as loud as you will on the take while it measures (5 s, or 10 s if your loudest part is short and comes and goes).
4. Follow the advice: turn the preamp (on an Apollo, until the knob reaches the yellow mark), then measure again.

The trim changes Recording Level makes can be undone with Cmd+Z in LUNA.

Your settings (target, count-in, measurement length, language and knob calibration) are kept in LUNA's own preferences, so updating Recording Level doesn't reset them. Closing the window while it measures doesn't leave input monitoring on: the measurement finishes in the background and puts it back as it was.

### Compatibility

| Interface | How it works | Tested |
|---|---|---|
| **Apollo Twin X Gen 1** | Apollo mode: reads the preamp gain from UAD Console, knob with target mark, advice in preamp dB | **Yes** |
| **Other Apollo models** | Should work the same way (LUNA gives the same Console data). If the knob scale looks off, use **Calibrate knob** and turn the preamp from end to end | Not yet |
| **Any other interface** | LUNA doesn't report its preamp gain: no knob, and the advice is given in dB ("raise your interface's preamp by about 6 dB") | Simulated only |

The line under the steps tells you which mode is active. The knob scale is 30–65 dB by default (the Twin X Gen 1 preamp doesn't go below 30 dB); it widens automatically if your Apollo reports a gain outside that range.

### What's new

**1.2.4**
- Version number update so UA Universe picks up the latest release. No change in how it works.

**1.2.1**
- Your settings are kept in LUNA, so updating the add-on doesn't reset them.
- Closing the window during a measurement no longer leaves input monitoring on.
- The tutorial doesn't come back after an update once you have closed it.
- Built with the LUNA Builder SDK 3.1.3, for LUNA 3.1.3.

**1.2.0**
- Changing the target after measuring now updates the advice, the strip results and the knob mark.
- Count-in before measuring: off, 3 s (default) or 5 s.
- Measurement length: 5 s (default) or 10 s.
- Built-in tutorial (the **?** button).
- Opening or closing another session no longer clears your measurements.

### Installing

Download **`recording-level.lunaaddon`** from the [latest release](https://github.com/humphrey6120-bit/recording-level/releases/latest) and double-click it; LUNA asks to add it. Open it from **Add Ons > Windows > Recording Level**. Requires LUNA 3.1.2 or later.

### Languages

Español, English, Català, Français, Deutsch, Italiano and Português (selector at the top right). The Catalan, French, German, Italian and Portuguese translations have not yet been reviewed by native speakers.

### Limitations

- The level is read from LUNA's track meter, which LUNA sends a few times per second: very short transients between readings can be missed. Play your loudest part for the whole measurement.
- The average targets are approximate (estimated from the peak readings).
- Recording Level can't change the preamp itself: you turn it on the interface or in UAD Console.

---

## Licence

Recording Level is released under the **Apache License 2.0** (see `LICENSE` and `NOTICE`).
It includes Universal Audio's `@uaudio/luna-builder-sdk`, also Apache 2.0: see `vendor/LICENSE` and `vendor/NOTICE`.

For development, see [DEVELOPING.md](DEVELOPING.md).

© 2026 Juan Bru
