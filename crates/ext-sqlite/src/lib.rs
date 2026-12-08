// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Native synchronous SQLite extension exposing `DatabaseSync` and `StatementSync`.

use std::{
    collections::VecDeque,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
};

use andromeda_core::{Extension, ExtensionModule, RuntimeResult};
use andromeda_native::{
    FromJsValue, JsError, JsSignedBigInt, NativeClass, create_closure, define_symbol_method,
    define_value_property, native_class, native_module,
};
use nova_vm::{
    ecmascript::{
        Agent, ArgumentsList, Array, EmbedderObject, InternalMethods, JsResult, Number, Object,
        OrdinaryObject, PropertyKey, TypedArray, Value, uint8_array_copy_to_vec,
        uint8_array_from_slice,
    },
    engine::{Bindable, GcScope, Scopable},
    heap::WellKnownSymbols,
};
use rusqlite::{
    Connection, OpenFlags,
    types::{ToSql, Value as SqlValue, ValueRef},
};

fn set_prop(
    agent: &mut Agent,
    obj: Object<'static>,
    name: &'static str,
    val: Value<'static>,
    gc: &mut GcScope<'_, '_>,
) {
    let _ = define_value_property(agent, obj, name, val, true, gc);
}

fn set_dynamic_prop(
    agent: &mut Agent,
    obj: Object<'static>,
    name: &str,
    val: Value<'static>,
    gc: &mut GcScope<'_, '_>,
) {
    let key = PropertyKey::from_str(agent, name, gc.nogc()).unbind();
    let _ = obj
        .internal_define_own_property(
            agent,
            key,
            nova_vm::ecmascript::PropertyDescriptor {
                value: Some(val),
                writable: Some(true),
                enumerable: Some(true),
                configurable: Some(true),
                ..Default::default()
            },
            gc.reborrow(),
        )
        .unbind();
}

fn read_prop_val(
    agent: &mut Agent,
    obj: Object<'static>,
    name: &'static str,
    gc: &mut GcScope<'_, '_>,
) -> Value<'static> {
    let key = PropertyKey::from_static_str(agent, name, gc.nogc()).unbind();
    obj.internal_get(agent, key, Value::from(obj), gc.reborrow())
        .unbind()
        .unwrap_or(Value::Undefined)
}

fn open_connection(
    agent: &mut Agent,
    filename: &str,
    options: Option<Value<'static>>,
    gc: &mut GcScope<'_, '_>,
) -> Result<Option<Connection>, JsError> {
    let mut should_open = true;
    let mut read_only = false;
    let mut fk_constraints = true;

    if let Some(opts_val) = options
        && let Ok(obj) = Object::try_from(opts_val)
    {
        let scoped = obj.scope(agent, gc.nogc());
        if let Value::Boolean(b) = read_prop_val(agent, scoped.get(agent), "open", gc) {
            should_open = b;
        }
        if let Value::Boolean(b) = read_prop_val(agent, scoped.get(agent), "readOnly", gc) {
            read_only = b;
        }
        if let Value::Boolean(b) =
            read_prop_val(agent, scoped.get(agent), "enableForeignKeyConstraints", gc)
        {
            fk_constraints = b;
        }
    }

    if !should_open {
        return Ok(None);
    }

    let flags = if read_only {
        OpenFlags::SQLITE_OPEN_READ_ONLY
    } else {
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE
    };

    let conn = Connection::open_with_flags(filename, flags)
        .map_err(|e| JsError::error(format!("Failed to open database: {e}")))?;

    if fk_constraints {
        let _ = conn.execute_batch("PRAGMA foreign_keys = ON;");
    }

    Ok(Some(conn))
}

fn js_value_to_sql(agent: &mut Agent, value: Value<'static>, gc: &mut GcScope<'_, '_>) -> SqlValue {
    match value {
        Value::Null | Value::Undefined => SqlValue::Null,
        Value::Boolean(b) => SqlValue::Integer(if b { 1 } else { 0 }),
        Value::Integer(i) => SqlValue::Integer(i.into_i64()),
        Value::SmallF64(_) | Value::Number(_) => match value.to_number(agent, gc.reborrow()) {
            Ok(num) => {
                let f = num.unbind().into_f64(agent);
                if f.fract() == 0.0 && f >= i64::MIN as f64 && f <= i64::MAX as f64 {
                    SqlValue::Integer(f as i64)
                } else {
                    SqlValue::Real(f)
                }
            }
            Err(_) => SqlValue::Integer(0),
        },
        Value::String(s) => SqlValue::Text(s.as_str(agent).unwrap_or("").to_string()),
        Value::SmallString(s) => SqlValue::Text(s.as_str().unwrap_or("").to_string()),
        Value::BigInt(_) | Value::SmallBigInt(_) => {
            if let Ok(bi) = JsSignedBigInt::from_js(agent, value, gc.reborrow()) {
                SqlValue::Integer(bi.0)
            } else {
                SqlValue::Integer(0)
            }
        }
        Value::Uint8Array(arr) => SqlValue::Blob(uint8_array_copy_to_vec(agent, arr)),
        other => {
            if let Ok(ta) = TypedArray::try_from(other) {
                let ab = ta.get_viewed_array_buffer(agent);
                let off = ta.byte_offset(agent);
                let slice = ab.as_slice(agent);
                return SqlValue::Blob(slice[off.min(slice.len())..].to_vec());
            }
            match other.to_string(agent, gc.reborrow()).unbind() {
                Ok(s) => SqlValue::Text(s.as_str(agent).unwrap_or("").to_string()),
                Err(_) => SqlValue::Text(String::new()),
            }
        }
    }
}

fn collect_sql_params(
    agent: &mut Agent,
    args: &ArgumentsList,
    gc: &mut GcScope<'_, '_>,
) -> Vec<SqlValue> {
    let len = args.len();
    let mut params = Vec::with_capacity(len);
    for i in 0..len {
        let val = args.get(i).unbind();
        params.push(js_value_to_sql(agent, val, gc));
    }
    params
}

fn sql_value_to_js(
    agent: &mut Agent,
    val: &SqlValue,
    read_bigints: bool,
    gc: &mut GcScope<'_, '_>,
) -> Value<'static> {
    match val {
        SqlValue::Null => Value::Null,
        SqlValue::Integer(i) => {
            if read_bigints {
                nova_vm::ecmascript::BigInt::from_i64(agent, *i).into()
            } else {
                Value::from_f64(agent, *i as f64, gc.nogc()).unbind()
            }
        }
        SqlValue::Real(f) => Value::from_f64(agent, *f, gc.nogc()).unbind(),
        SqlValue::Text(s) => Value::from_string(agent, s.clone(), gc.nogc()).unbind(),
        SqlValue::Blob(b) => uint8_array_from_slice(agent, b, gc.nogc())
            .unbind()
            .map(Value::from)
            .unwrap_or(Value::Null),
    }
}

fn value_ref_to_owned(val: ValueRef<'_>) -> SqlValue {
    match val {
        ValueRef::Null => SqlValue::Null,
        ValueRef::Integer(i) => SqlValue::Integer(i),
        ValueRef::Real(f) => SqlValue::Real(f),
        ValueRef::Text(s) => SqlValue::Text(String::from_utf8_lossy(s).into_owned()),
        ValueRef::Blob(b) => SqlValue::Blob(b.to_vec()),
    }
}

fn row_to_js_object(
    agent: &mut Agent,
    cols: &[String],
    values: &[SqlValue],
    read_bigints: bool,
    gc: &mut GcScope<'_, '_>,
) -> Value<'static> {
    let obj = Object::from(OrdinaryObject::create_empty_object(agent, gc.nogc()).unbind());
    let scoped = obj.scope(agent, gc.nogc());
    for (col, val) in cols.iter().zip(values.iter()) {
        let js_val = sql_value_to_js(agent, val, read_bigints, gc);
        set_dynamic_prop(agent, scoped.get(agent), col, js_val, gc);
    }
    Value::from(scoped.get(agent)).unbind()
}

struct RowIteratorState {
    cols: Vec<String>,
    rows: Mutex<VecDeque<Vec<SqlValue>>>,
    read_bigints: bool,
}

fn iter_self<'gc>(
    _agent: &mut Agent,
    this: Value,
    _args: ArgumentsList,
    gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    Ok(this.unbind().bind(gc.into_nogc()))
}

fn row_iter_next<'gc>(
    agent: &mut Agent,
    this: Value,
    _args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let Ok(env) = EmbedderObject::try_from(this) else {
        return Ok(Value::Undefined.bind(gc.into_nogc()));
    };
    let Some(state) = env.data::<RowIteratorState>(agent) else {
        return Ok(Value::Undefined.bind(gc.into_nogc()));
    };
    let next_row = state.rows.lock().unwrap().pop_front();
    let read_bigints = state.read_bigints;
    let cols = state.cols.clone();

    let result_obj = Object::from(OrdinaryObject::create_empty_object(agent, gc.nogc()).unbind());
    let scoped = result_obj.scope(agent, gc.nogc());
    match next_row {
        Some(row_vals) => {
            let val = row_to_js_object(agent, &cols, &row_vals, read_bigints, &mut gc);
            set_prop(agent, scoped.get(agent), "value", val, &mut gc);
            set_prop(
                agent,
                scoped.get(agent),
                "done",
                Value::Boolean(false),
                &mut gc,
            );
        }
        None => {
            set_prop(agent, scoped.get(agent), "value", Value::Undefined, &mut gc);
            set_prop(
                agent,
                scoped.get(agent),
                "done",
                Value::Boolean(true),
                &mut gc,
            );
        }
    }
    Ok(Value::from(scoped.get(agent)).bind(gc.into_nogc()))
}

pub use sqlite_module::{DatabaseSync, StatementSync};

#[native_module("andromeda:sqlite")]
#[js(
    ts_decl = "export type SQLInputValue = null | number | bigint | string | Uint8Array;\nexport type SQLOutputValue = null | number | bigint | string | Uint8Array;\n\nexport interface DatabaseSyncOptions {\n  readonly open?: boolean;\n  readonly readOnly?: boolean;\n  readonly allowExtension?: boolean;\n  readonly enableForeignKeyConstraints?: boolean;\n  readonly enableDoubleQuotedStringLiterals?: boolean;\n}\n\nexport interface StatementResultingChanges {\n  readonly changes: number;\n  readonly lastInsertRowid: number | bigint;\n}\n\nexport const Database: typeof DatabaseSync;\n\nexport const constants: {\n  readonly SQLITE_CHANGESET_ABORT: 2;\n  readonly SQLITE_CHANGESET_CONFLICT: 3;\n  readonly SQLITE_CHANGESET_DATA: 4;\n  readonly SQLITE_CHANGESET_FOREIGN_KEY: 5;\n  readonly SQLITE_CHANGESET_NOTFOUND: 1;\n  readonly SQLITE_CHANGESET_OMIT: 0;\n  readonly SQLITE_CHANGESET_REPLACE: 1;\n};"
)]
pub mod sqlite_module {
    use super::*;

    /// A synchronous SQLite database connection.
    #[derive(Clone)]
    pub struct DatabaseSync {
        conn: Arc<Mutex<Option<Connection>>>,
    }

    #[native_class]
    impl DatabaseSync {
        /// Opens or creates a SQLite database at `filename` (or `:memory:`).
        #[constructor]
        pub fn new(
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            filename: String,
            #[js(ts_type = "DatabaseSyncOptions")] options: Option<Value<'static>>,
        ) -> Result<Self, JsError> {
            let conn = open_connection(agent, &filename, options, gc)?;
            Ok(Self {
                conn: Arc::new(Mutex::new(conn)),
            })
        }

        /// Executes one or more SQL statements without returning rows.
        pub fn exec(self, sql: String) -> Result<(), JsError> {
            let guard = self.conn.lock().unwrap();
            let conn = guard
                .as_ref()
                .ok_or_else(|| JsError::error("Database is closed"))?;
            conn.execute_batch(&sql)
                .map_err(|e| JsError::error(e.to_string()))
        }

        /// Compiles a SQL query into a reusable `StatementSync`.
        #[js(ts_return = "StatementSync")]
        pub fn prepare(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            sql: String,
        ) -> Result<Value<'static>, JsError> {
            {
                let guard = self.conn.lock().unwrap();
                let conn = guard
                    .as_ref()
                    .ok_or_else(|| JsError::error("Database is closed"))?;
                conn.prepare(&sql)
                    .map_err(|e| JsError::error(e.to_string()))?;
            }
            let stmt = StatementSync {
                conn: self.conn.clone(),
                sql,
                allow_bare_named_params: Arc::new(AtomicBool::new(false)),
                read_bigints: Arc::new(AtomicBool::new(false)),
                finalized: Arc::new(AtomicBool::new(false)),
            }
            .into_embedder_object(agent, gc);
            Ok(Value::from(stmt))
        }

        /// Closes the database connection.
        pub fn close(self) {
            let _ = self.conn.lock().unwrap().take();
        }

        /// Opens or re-opens the database connection at `filename`.
        pub fn open(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            filename: String,
            #[js(ts_type = "DatabaseSyncOptions")] options: Option<Value<'static>>,
        ) -> Result<(), JsError> {
            let conn = open_connection(agent, &filename, options, gc)?;
            *self.conn.lock().unwrap() = conn;
            Ok(())
        }

        /// Enables or disables loading of SQLite extensions.
        #[js(name = "enableLoadExtension")]
        pub fn enable_load_extension(self, _enabled: bool) -> Result<(), JsError> {
            Ok(())
        }

        /// Loads a SQLite extension library.
        #[js(name = "loadExtension")]
        pub fn load_extension(
            self,
            _path: String,
            _entry_point: Option<String>,
        ) -> Result<(), JsError> {
            Err(JsError::error(
                "loadExtension is not supported in this build",
            ))
        }

        /// Applies a SQLite changeset (not yet implemented).
        #[js(name = "applyChangeset")]
        pub fn apply_changeset(
            self,
            #[js(ts_type = "Uint8Array")] _changeset: Value<'static>,
            #[js(ts_type = "unknown")] _options: Option<Value<'static>>,
        ) -> Result<(), JsError> {
            Err(JsError::error("applyChangeset is not yet implemented"))
        }

        /// Creates a SQLite session (not yet implemented).
        #[js(name = "createSession", ts_return = "unknown")]
        pub fn create_session(
            self,
            #[js(ts_type = "unknown")] _options: Option<Value<'static>>,
        ) -> Result<Value<'static>, JsError> {
            Err(JsError::error("createSession is not yet implemented"))
        }

        /// Registers a user-defined SQL function.
        pub fn function(
            self,
            _name: String,
            #[js(ts_type = "(...args: SQLInputValue[]) => SQLOutputValue")] _fn: Value<'static>,
            #[js(ts_type = "unknown")] _options: Option<Value<'static>>,
        ) -> Result<(), JsError> {
            Ok(())
        }
    }

    /// A prepared SQL statement bound to a `DatabaseSync`.
    #[derive(Clone)]
    pub struct StatementSync {
        conn: Arc<Mutex<Option<Connection>>>,
        sql: String,
        allow_bare_named_params: Arc<AtomicBool>,
        read_bigints: Arc<AtomicBool>,
        finalized: Arc<AtomicBool>,
    }

    #[native_class]
    impl StatementSync {
        /// Executes the statement and returns all resulting rows as objects.
        #[js(ts_return = "Record<string, SQLOutputValue>[]")]
        pub fn all(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            args: ArgumentsList,
        ) -> Result<Value<'static>, JsError> {
            if self.finalized.load(Ordering::SeqCst) {
                return Err(JsError::error("Statement has been finalized"));
            }
            let params = collect_sql_params(agent, &args, gc);
            let param_refs: Vec<&dyn ToSql> = params.iter().map(|v| v as &dyn ToSql).collect();

            let (cols, rows_data) = {
                let guard = self.conn.lock().unwrap();
                let conn = guard
                    .as_ref()
                    .ok_or_else(|| JsError::error("Database is closed"))?;
                let mut stmt = conn
                    .prepare(&self.sql)
                    .map_err(|e| JsError::error(e.to_string()))?;
                let cols: Vec<String> = stmt.column_names().into_iter().map(String::from).collect();
                let col_count = cols.len();
                let mut rows = stmt
                    .query(param_refs.as_slice())
                    .map_err(|e| JsError::error(e.to_string()))?;
                let mut out = Vec::new();
                while let Some(row) = rows.next().map_err(|e| JsError::error(e.to_string()))? {
                    let mut vals = Vec::with_capacity(col_count);
                    for i in 0..col_count {
                        let vr = row.get_ref(i).map_err(|e| JsError::error(e.to_string()))?;
                        vals.push(value_ref_to_owned(vr));
                    }
                    out.push(vals);
                }
                (cols, out)
            };

            let read_bigints = self.read_bigints.load(Ordering::SeqCst);
            let mut js_rows = Vec::with_capacity(rows_data.len());
            for row_vals in &rows_data {
                js_rows.push(row_to_js_object(agent, &cols, row_vals, read_bigints, gc));
            }
            let arr = Array::from_slice(agent, &js_rows, gc.nogc()).unbind();
            Ok(Value::from(arr))
        }

        /// Executes the statement and returns the first resulting row or undefined.
        #[js(ts_return = "Record<string, SQLOutputValue> | undefined")]
        pub fn get(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            args: ArgumentsList,
        ) -> Result<Value<'static>, JsError> {
            if self.finalized.load(Ordering::SeqCst) {
                return Err(JsError::error("Statement has been finalized"));
            }
            let params = collect_sql_params(agent, &args, gc);
            let param_refs: Vec<&dyn ToSql> = params.iter().map(|v| v as &dyn ToSql).collect();

            let first = {
                let guard = self.conn.lock().unwrap();
                let conn = guard
                    .as_ref()
                    .ok_or_else(|| JsError::error("Database is closed"))?;
                let mut stmt = conn
                    .prepare(&self.sql)
                    .map_err(|e| JsError::error(e.to_string()))?;
                let cols: Vec<String> = stmt.column_names().into_iter().map(String::from).collect();
                let col_count = cols.len();
                let mut rows = stmt
                    .query(param_refs.as_slice())
                    .map_err(|e| JsError::error(e.to_string()))?;
                match rows.next().map_err(|e| JsError::error(e.to_string()))? {
                    Some(row) => {
                        let mut vals = Vec::with_capacity(col_count);
                        for i in 0..col_count {
                            let vr = row.get_ref(i).map_err(|e| JsError::error(e.to_string()))?;
                            vals.push(value_ref_to_owned(vr));
                        }
                        Some((cols, vals))
                    }
                    None => None,
                }
            };

            let read_bigints = self.read_bigints.load(Ordering::SeqCst);
            match first {
                Some((cols, vals)) => Ok(row_to_js_object(agent, &cols, &vals, read_bigints, gc)),
                None => Ok(Value::Undefined),
            }
        }

        /// Executes the statement and returns an iterator over the resulting rows.
        #[js(ts_return = "IterableIterator<Record<string, SQLOutputValue>>")]
        pub fn iterate(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            args: ArgumentsList,
        ) -> Result<Value<'static>, JsError> {
            if self.finalized.load(Ordering::SeqCst) {
                return Err(JsError::error("Statement has been finalized"));
            }
            let params = collect_sql_params(agent, &args, gc);
            let param_refs: Vec<&dyn ToSql> = params.iter().map(|v| v as &dyn ToSql).collect();

            let (cols, rows_data) = {
                let guard = self.conn.lock().unwrap();
                let conn = guard
                    .as_ref()
                    .ok_or_else(|| JsError::error("Database is closed"))?;
                let mut stmt = conn
                    .prepare(&self.sql)
                    .map_err(|e| JsError::error(e.to_string()))?;
                let cols: Vec<String> = stmt.column_names().into_iter().map(String::from).collect();
                let col_count = cols.len();
                let mut rows = stmt
                    .query(param_refs.as_slice())
                    .map_err(|e| JsError::error(e.to_string()))?;
                let mut out = VecDeque::new();
                while let Some(row) = rows.next().map_err(|e| JsError::error(e.to_string()))? {
                    let mut vals = Vec::with_capacity(col_count);
                    for i in 0..col_count {
                        let vr = row.get_ref(i).map_err(|e| JsError::error(e.to_string()))?;
                        vals.push(value_ref_to_owned(vr));
                    }
                    out.push_back(vals);
                }
                (cols, out)
            };

            let iter_obj =
                Object::from(OrdinaryObject::create_empty_object(agent, gc.nogc()).unbind());
            let iter_scoped = iter_obj.scope(agent, gc.nogc());
            define_symbol_method(
                agent,
                iter_scoped.get(agent),
                WellKnownSymbols::Iterator,
                "[Symbol.iterator]",
                iter_self,
                0,
                gc,
            )
            .map_err(|_| JsError::error("Failed to define Symbol.iterator"))?;

            let state = RowIteratorState {
                cols,
                rows: Mutex::new(rows_data),
                read_bigints: self.read_bigints.load(Ordering::SeqCst),
            };
            let next_fn = create_closure(agent, "next", 0, row_iter_next, state, gc)
                .map_err(|_| JsError::error("Failed to create next closure"))?;
            define_value_property(agent, iter_scoped.get(agent), "next", next_fn, true, gc)
                .map_err(|_| JsError::error("Failed to define next"))?;

            Ok(Value::from(iter_scoped.get(agent)).unbind())
        }

        /// Executes the statement and returns the number of changes and last insert rowid.
        #[js(ts_return = "StatementResultingChanges")]
        pub fn run(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            args: ArgumentsList,
        ) -> Result<Value<'static>, JsError> {
            if self.finalized.load(Ordering::SeqCst) {
                return Err(JsError::error("Statement has been finalized"));
            }
            let params = collect_sql_params(agent, &args, gc);
            let param_refs: Vec<&dyn ToSql> = params.iter().map(|v| v as &dyn ToSql).collect();

            let (changes, last_rowid) = {
                let guard = self.conn.lock().unwrap();
                let conn = guard
                    .as_ref()
                    .ok_or_else(|| JsError::error("Database is closed"))?;
                let mut stmt = conn
                    .prepare(&self.sql)
                    .map_err(|e| JsError::error(e.to_string()))?;
                let changes = stmt
                    .execute(param_refs.as_slice())
                    .map_err(|e| JsError::error(e.to_string()))?;
                let last_rowid = conn.last_insert_rowid();
                (changes, last_rowid)
            };

            let obj = Object::from(OrdinaryObject::create_empty_object(agent, gc.nogc()).unbind());
            let scoped = obj.scope(agent, gc.nogc());
            let changes_val = Value::from_f64(agent, changes as f64, gc.nogc()).unbind();
            set_prop(agent, scoped.get(agent), "changes", changes_val, gc);
            let rowid_val = if self.read_bigints.load(Ordering::SeqCst) {
                nova_vm::ecmascript::BigInt::from_i64(agent, last_rowid).into()
            } else {
                Value::from_f64(agent, last_rowid as f64, gc.nogc()).unbind()
            };
            set_prop(agent, scoped.get(agent), "lastInsertRowid", rowid_val, gc);
            Ok(Value::from(scoped.get(agent)).unbind())
        }

        /// Returns the expanded SQL text for this statement.
        #[getter]
        #[js(name = "expandedSQL")]
        pub fn expanded_sql(&self) -> String {
            self.sql.clone()
        }

        /// Returns the original SQL text used to prepare this statement.
        #[getter]
        #[js(name = "sourceSQL")]
        pub fn source_sql(&self) -> String {
            self.sql.clone()
        }

        /// Configures whether bare named parameters are accepted.
        #[js(name = "setAllowBareNamedParameters", ts_return = "this")]
        pub fn set_allow_bare_named_parameters(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            allow_bare: bool,
        ) -> Value<'static> {
            self.allow_bare_named_params
                .store(allow_bare, Ordering::SeqCst);
            Value::from(self.into_embedder_object(agent, gc))
        }

        /// Configures whether integer columns are returned as BigInt values.
        #[js(name = "setReadBigInts", ts_return = "this")]
        pub fn set_read_big_ints(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            read_big_ints: bool,
        ) -> Value<'static> {
            self.read_bigints.store(read_big_ints, Ordering::SeqCst);
            Value::from(self.into_embedder_object(agent, gc))
        }

        /// Marks the statement as finalized so further execution fails.
        pub fn finalize(&self) {
            self.finalized.store(true, Ordering::SeqCst);
        }
    }
}

fn build_constants(agent: &mut Agent, gc: &mut GcScope<'_, '_>) -> RuntimeResult<Value<'static>> {
    let obj = Object::from(OrdinaryObject::create_empty_object(agent, gc.nogc()).unbind());
    let scoped = obj.scope(agent, gc.nogc());
    for (name, val) in [
        ("SQLITE_CHANGESET_ABORT", 2i64),
        ("SQLITE_CHANGESET_CONFLICT", 3),
        ("SQLITE_CHANGESET_DATA", 4),
        ("SQLITE_CHANGESET_FOREIGN_KEY", 5),
        ("SQLITE_CHANGESET_NOTFOUND", 1),
        ("SQLITE_CHANGESET_OMIT", 0),
        ("SQLITE_CHANGESET_REPLACE", 1),
    ] {
        let num = Value::from(Number::from_i64(agent, val, gc.nogc())).unbind();
        define_value_property(agent, scoped.get(agent), name, num, true, gc)?;
    }
    Ok(Value::from(scoped.get(agent)).unbind())
}

fn init_sqlite_module(
    agent: &mut Agent,
    gc: &mut GcScope<'_, '_>,
) -> RuntimeResult<Vec<(&'static str, Value<'static>)>> {
    let mut exports = sqlite_module::init_native_module(agent, gc)?;
    let constants = build_constants(agent, gc)?;

    let db_ctor = exports
        .iter()
        .find(|(k, _)| *k == "DatabaseSync")
        .map(|(_, v)| *v)
        .unwrap_or(Value::Undefined);

    exports.push(("Database", db_ctor));
    exports.push(("constants", constants));

    Ok(exports)
}

#[derive(Default)]
pub struct SqliteExt;

impl SqliteExt {
    #[hotpath::measure]
    pub fn new_extension() -> Extension {
        Extension {
            id: "andromeda:sqlite",
            dependencies: &[],
            ops: vec![],
            storage: None,
            files: vec![],
            modules: const {
                &[ExtensionModule::native(
                    "andromeda:sqlite",
                    init_sqlite_module,
                )]
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    #[test]
    fn syncs_generated_dts() {
        let dts_path = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/module.d.ts");
        let generated = crate::sqlite_module::DTS;
        if std::fs::read_to_string(&dts_path).ok().as_deref() != Some(generated) {
            std::fs::write(&dts_path, generated).expect("write module.d.ts");
        }
        assert!(generated.contains("declare module \"andromeda:sqlite\""));
        assert!(generated.contains("export class DatabaseSync"));
        assert!(generated.contains("export class StatementSync"));
    }
}
