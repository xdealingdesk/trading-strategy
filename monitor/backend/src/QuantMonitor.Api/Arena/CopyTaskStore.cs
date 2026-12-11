namespace QuantMonitor.Api.Arena;

/// <summary>Persisted copy-trading tasks. The follower count of a trader is the number of real, active tasks.</summary>
public sealed class CopyTaskStore
{
    private readonly object _sync = new();
    private readonly Dictionary<string, CopyTaskState> _tasks = new(StringComparer.Ordinal);
    private readonly ArenaDatabase _db;

    public CopyTaskStore(ArenaDatabase db)
    {
        _db = db;
        foreach (var task in _db.Query("SELECT data FROM arena_copy_tasks", r => AccountStore.FromJson<CopyTaskState>(r.GetString(0))))
        {
            _tasks[task.TaskId] = task;
        }
    }

    public CopyTaskState? Find(string taskId)
    {
        lock (_sync) return _tasks.GetValueOrDefault(taskId);
    }

    public IReadOnlyList<CopyTaskState> OfUser(string userKey)
    {
        lock (_sync) return _tasks.Values.Where(t => t.UserKey == userKey).OrderByDescending(t => t.CreatedAtUnix).ToList();
    }

    public IReadOnlyList<CopyTaskState> ActiveFor(string traderId)
    {
        lock (_sync) return _tasks.Values.Where(t => t.Active && t.TargetTraderId == traderId).OrderBy(t => t.CreatedAtUnix).ToList();
    }

    /// <summary>Distinct users that currently copy the trader.</summary>
    public int FollowersOf(string traderId)
    {
        lock (_sync)
        {
            return _tasks.Values.Where(t => t.Active && t.TargetTraderId == traderId).Select(t => t.UserKey).Distinct().Count();
        }
    }

    public int Count
    {
        get
        {
            lock (_sync) return _tasks.Count;
        }
    }

    public void Save(CopyTaskState task)
    {
        lock (_sync) _tasks[task.TaskId] = task;
        _db.Execute(
            """
            INSERT INTO arena_copy_tasks(task_id, user_key, data) VALUES ($id, $u, $d)
            ON CONFLICT(task_id) DO UPDATE SET data = excluded.data
            """,
            ("$id", task.TaskId), ("$u", task.UserKey), ("$d", AccountStore.ToJson(task)));
    }

    public void Delete(string taskId)
    {
        lock (_sync) _tasks.Remove(taskId);
        _db.Execute("DELETE FROM arena_copy_tasks WHERE task_id = $id", ("$id", taskId));
    }
}
