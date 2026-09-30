// SpeechPacer.cs: lengthens the pauses inside a Gemini Live reply, by an irregular amount each time,
// before the audio is played. C# port of speech-pacing.js from the VOICE Gemini Live Lab.
//
// Why: Gemini's voice shortens every "..." of a non-fluent patient to a brief, even gap (under about 0.9 s),
// which sounds like metered word-by-word pacing. Real word-finding blocks are long and uneven.
// Only silence is added: the speech itself is not touched, so the words and the avatar's lips stay in step.
//
// Input: Gemini Live output audio, 24 kHz, 16-bit, mono PCM (the base64-decoded inlineData of each
// serverContent.modelTurn part). Speech frames pass straight through; a run of quiet frames is held until
// speech resumes, then released stretched. The quiet at the end of a reply is not stretched, so the turn
// ends when it would have.
//
// Usage (one pacer per session, called from one thread):
//   var pacer = new SpeechPacer();                        // Maria's settings from the demo
//   on each audio part:      Play(pacer.Push(SpeechPacer.FromBytes(pcmBytes)));   // may be empty while a pause is held
//   on turnComplete:         Play(pacer.End());           // also fine on generationComplete; a second End() returns nothing
//   on interrupted:          pacer.Reset();  and clear your own playback queue
//   SpeechPacer.ToFloats(samples) converts to Unity's -1..1 floats. Resample after pacing if your output rate is not 24 kHz.

using System;
using System.Collections.Generic;

public sealed class SpeechPacer
{
    public const int SampleRate = 24000;
    const int Frame = 240; // 10 ms at 24 kHz

    readonly double stretchLo, stretchHi, minPauseS, maxPauseS, quietLevel;
    readonly Func<double> random;

    readonly List<short[]> quiet = new List<short[]>(); // held quiet frames
    short[] partial = new short[0];                     // samples short of a whole frame
    bool spoken;                                        // speech has started in this reply

    /// <summary>Seconds of pause added in the current reply.</summary>
    public double AddedSeconds { get; private set; }

    /// <param name="stretchLo">smallest random stretch factor for a pause (demo: 1.6)</param>
    /// <param name="stretchHi">largest random stretch factor for a pause (demo: 2.6)</param>
    /// <param name="minPauseS">quiet shorter than this is part of the speech (a stop consonant, a breath)</param>
    /// <param name="maxPauseS">no pause grows beyond this (demo: 2.2 s)</param>
    /// <param name="quietDb">a 10 ms frame below this level (dBFS) is quiet</param>
    /// <param name="random">0..1 random source; defaults to System.Random</param>
    public SpeechPacer(double stretchLo = 1.6, double stretchHi = 2.6, double minPauseS = 0.15,
                       double maxPauseS = 2.2, double quietDb = -42, Func<double> random = null)
    {
        this.stretchLo = stretchLo;
        this.stretchHi = stretchHi;
        this.minPauseS = minPauseS;
        this.maxPauseS = maxPauseS;
        quietLevel = Math.Pow(10, quietDb / 20);
        if (random == null) { var rng = new Random(); random = rng.NextDouble; }
        this.random = random;
        Reset();
    }

    /// <summary>A new reply (or an interruption): nothing held, no partial frame.</summary>
    public void Reset()
    {
        partial = new short[0];
        quiet.Clear();
        spoken = false;
        AddedSeconds = 0;
    }

    /// <summary>RMS level of a frame, 0..1.</summary>
    static double Level(short[] frame)
    {
        double s = 0;
        for (int i = 0; i < frame.Length; i++) { double v = frame[i] / 32768.0; s += v * v; }
        return Math.Sqrt(s / frame.Length);
    }

    /// <summary>PCM in, PCM out (possibly empty: a pause is held until it ends).</summary>
    public short[] Push(short[] pcm)
    {
        var output = new List<short>(pcm.Length + partial.Length);
        short[] buf = pcm;
        if (partial.Length > 0)
        {
            buf = new short[partial.Length + pcm.Length];
            Array.Copy(partial, buf, partial.Length);
            Array.Copy(pcm, 0, buf, partial.Length, pcm.Length);
        }
        int whole = buf.Length - (buf.Length % Frame);
        for (int i = 0; i < whole; i += Frame)
        {
            var frame = new short[Frame];
            Array.Copy(buf, i, frame, 0, Frame);
            if (Level(frame) < quietLevel)
            {
                if (spoken) quiet.Add(frame); else output.AddRange(frame);
                continue;
            }
            if (quiet.Count > 0) output.AddRange(Release());
            spoken = true;
            output.AddRange(frame);
        }
        partial = new short[buf.Length - whole];
        Array.Copy(buf, whole, partial, 0, partial.Length);
        return output.ToArray();
    }

    /// <summary>The reply's audio has all arrived: whatever is still held, unstretched (its trailing quiet).</summary>
    public short[] End()
    {
        var rest = new List<short>();
        foreach (var f in quiet) rest.AddRange(f);
        rest.AddRange(partial);
        Reset();
        return rest.ToArray();
    }

    /// <summary>A held pause, stretched. The added time is faint noise at the pause's quietest level, put in its
    /// middle, so its own edges (a breath, the end of a sound) stay as they were. Looping the quiet frames
    /// instead repeats the breath noise in them, which a listener heard as heavy panting.</summary>
    List<short> Release()
    {
        var frames = new List<short[]>(quiet);
        quiet.Clear();
        var result = new List<short>();
        double s = (double)(frames.Count * Frame) / SampleRate;
        if (s < minPauseS)
        {
            foreach (var f in frames) result.AddRange(f);
            return result;
        }
        // never shorter than the pause itself: one already longer than maxPauseS is left as it is
        double target = Math.Max(s, Math.Min(maxPauseS, s * (stretchLo + (stretchHi - stretchLo) * random())));
        int extra = (int)Math.Floor(((target - s) * SampleRate) / Frame + 0.5);
        double floor = Math.Pow(10, -60.0 / 20);
        foreach (var f in frames) floor = Math.Min(floor, Level(f));
        var fill = new short[extra * Frame];
        for (int i = 0; i < fill.Length; i++)
            fill[i] = (short)Math.Floor((random() * 2 - 1) * floor * 1.7 * 32767 + 0.5);
        int mid = frames.Count / 2;
        for (int i = 0; i < mid; i++) result.AddRange(frames[i]);
        result.AddRange(fill);
        for (int i = mid; i < frames.Count; i++) result.AddRange(frames[i]);
        AddedSeconds += target - s;
        return result;
    }

    /// <summary>Little-endian 16-bit PCM bytes (as Gemini sends them) to samples.</summary>
    public static short[] FromBytes(byte[] bytes)
    {
        var s = new short[bytes.Length / 2];
        Buffer.BlockCopy(bytes, 0, s, 0, s.Length * 2);
        return s;
    }

    /// <summary>Samples to Unity's -1..1 floats.</summary>
    public static float[] ToFloats(short[] samples)
    {
        var f = new float[samples.Length];
        for (int i = 0; i < samples.Length; i++) f[i] = samples[i] / 32768f;
        return f;
    }
}
