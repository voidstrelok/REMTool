using System.Collections.Concurrent;

// Guarda en memoria las últimas líneas de log para el modal de progreso del panel (GET /admin-api/progress).
public sealed class OpLog : ILoggerProvider
{
    private const int Max = 1000;
    private readonly ConcurrentQueue<Line> lines = new();
    private long seq;

    public sealed record Line(long Seq, DateTime At, string Level, string Text);

    public object After(long after) => new { last = Interlocked.Read(ref seq), lines = lines.Where(l => l.Seq > after).ToArray() };

    private void Add(LogLevel level, string text)
    {
        lines.Enqueue(new(Interlocked.Increment(ref seq), DateTime.Now, level.ToString(), text));
        while (lines.Count > Max) lines.TryDequeue(out _);
    }

    public ILogger CreateLogger(string category) => new Logger(this);
    public void Dispose() { }

    private sealed class Logger(OpLog log) : ILogger
    {
        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
        public bool IsEnabled(LogLevel level) => level >= LogLevel.Information;
        public void Log<TState>(LogLevel level, EventId id, TState state, Exception? ex, Func<TState, Exception?, string> formatter)
        {
            if (IsEnabled(level)) log.Add(level, formatter(state, ex) + (ex is null ? "" : $" — {ex.Message}"));
        }
    }
}
