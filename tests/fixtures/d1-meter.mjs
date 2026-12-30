// Local D1 only. Record counts, never query text, bindings or row contents.
export function meteredD1(db) {
  const cost = { reads: 0, writes: 0, statements: 0 };
  function measure(result) {
    cost.reads += result.meta.rows_read;
    cost.writes += result.meta.rows_written;
    cost.statements++;
    return result;
  }
  function wrap(stmt) {
    const all = async () => measure(await stmt.all());
    return {
      stmt, all, bind: (...args) => wrap(stmt.bind(...args)),
      run: async () => measure(await stmt.run()),
      // Drizzle's raw() omits metadata. These test queries use unique,
      // nonnumeric column names and preserve SELECT order via Object.values.
      raw: async () => (await all()).results.map(Object.values),
    };
  }
  const DB = {
    prepare: query => wrap(db.prepare(query)),
    batch: async statements => (await db.batch(statements.map(x => x.stmt))).map(measure),
  };
  return { DB, cost };
}
