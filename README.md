# Bar by Bar

A piano practice page. Open a MusicXML score, connect a MIDI piano, and learn it a few bars at a time:
listen, right hand, left hand, together, then in time with a grade for notes, timing and dynamics.

A passage counts as learned after two clean runs in a row at the written tempo, both hands, start to finish. Clean means the right notes (one slip in fifty is allowed) with nine in ten of them in time. Slower runs are practice. The number of runs can be changed in settings.

A new score is split into passages at its phrases: section lines, changes of key, metre or speed, slurs, long notes and rests, returning music and changes of texture, with a pull towards four bars. After a graded run the page offers the weakest few bars as a drill, which loops until it comes out clean and then goes back to the passage.

Each bar on the map is rated easy, medium or hard from the notes at the written tempo: how fast they come, jumps, wide or thick chords, a held line under a moving one, ornaments, and how the hands fit together. It's a guide worked out from the score, not a published grade.

**Follow** shows the whole piece as sheet music that keeps up with the player: it waits when they stop and goes back when they start a bar again. It listens through the microphone, or follows the keys of a connected MIDI piano. `src/follow.js` turns the sound into 80 semitone strengths 25 times a second and tracks the most likely place in the score. Nothing is recorded or sent anywhere. Once the microphone has been open, Listen, In time and the metronome are rendered ahead and played through an ordinary audio element until the browser is closed, because some iPhones silence Web Audio after that. On computer-played practice sessions it was tuned without, it showed the right bar or the one beside it 97% of the time. It moves only while it hears tones ringing on the way a piano's do, so talk, steps and a humming room leave it where it is. Two trackers run side by side: the one on screen only knows the bars nearby, and one that may go anywhere takes over only after explaining the playing clearly better for a while. `test/follow/` makes and scores such sessions (needs fluidsynth and ffmpeg).

`index.html` is the whole app in one file. Scores and progress stay in the browser that opened it.

- **iPhone and iPad:** open it in a browser app with Web MIDI, such as MIDIWeb Browser. Safari and Chrome there have no Web MIDI.
- **Computer:** open it in Chrome or Edge.
- **No piano:** the on-screen keys work for trying it out.

## How notes are judged

| In the score | What the app does |
| --- | --- |
| Ties | One key press for the whole length |
| Same key in both hands or voices at once | One press |
| Grace notes, trills, turns, tremolo | Optional, never counted as wrong |
| Free runs of 11 or more in a group, fermatas | Notes are graded; timing starts afresh afterwards |
| Pedal | Heard in playback, not graded |
| Note lengths | Not graded |
| Dynamics | Graded only within 8 bars of a written mark |
| Repeats | Not followed; you play the written bars once |

## Working on it

    npm install opensheetmusicdisplay@3.0.0
    node build.mjs

`src/engine.js` holds the score reader, the wait-for-me learner and the grader. `src/app.js` is the page.
New ways to open a score (PDF, photo) go in `importers` in `src/app.js` and return MusicXML.
Tests in `test/` need Playwright, and your own scores in `scores/`, which is never committed.

Notation is drawn by OpenSheetMusicDisplay (BSD-3-Clause) with VexFlow (MIT) and JSZip (MIT). Notices are in `licenses/` and inside the page.
