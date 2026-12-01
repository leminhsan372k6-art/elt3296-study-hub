// Fast Single-Compile Linux GCC C11 Judge (Compiles ONCE, executes all Sample + Hidden tests via fork/waitpid in 1 HTTP call!)

function toByteArray(spec) {
  if (!spec) return [];
  if (Array.isArray(spec.bytes)) return spec.bytes;
  if (typeof spec.text === 'string') return [...new TextEncoder().encode(spec.text)];
  if (typeof spec.repeatText === 'string' && spec.repeatCount > 0) {
    const unit = [...new TextEncoder().encode(spec.repeatText)];
    const out = new Array(unit.length * spec.repeatCount);
    for (let r = 0; r < spec.repeatCount; r++) {
      for (let j = 0; j < unit.length; j++) out[r * unit.length + j] = unit[j];
    }
    return out;
  }
  return [];
}

export function getSpecByteLength(spec) {
  if (!spec) return 0;
  if (Array.isArray(spec.repeatBytes) && spec.repeatCount > 0) return spec.repeatBytes.length * spec.repeatCount;
  if (typeof spec.repeatText === 'string' && spec.repeatCount > 0) {
    return new TextEncoder().encode(spec.repeatText).length * spec.repeatCount;
  }
  if (Array.isArray(spec.bytes)) return spec.bytes.length;
  if (typeof spec.text === 'string') return new TextEncoder().encode(spec.text).length;
  return 0;
}

export function buildSetupSummary(tc) {
  if (!tc?.setup) return '';
  const items = [];
  if (Array.isArray(tc.setup.dirs)) {
    for (const d of tc.setup.dirs) items.push(`${d}/ [DIR]`);
  }
  if (Array.isArray(tc.setup.files)) {
    for (const f of tc.setup.files) {
      const len = getSpecByteLength(f);
      const modeTag = f.mode ? `, 0${f.mode.toString(8).padStart(3, '0')}` : '';
      items.push(`${f.path} [${len}B${modeTag}]`);
    }
  }
  return items.join(', ');
}

export function buildCheckFileSummary(tc) {
  if (!tc?.checkFile?.path) return '';
  const len = getSpecByteLength(tc.checkFile);
  return `${tc.checkFile.path} [${len}B]`;
}

export function formatStdinPreview(stdin) {
  const clean = String(stdin ?? '').replace(/\r\n/g, '\n').trimEnd();
  if (!clean) return '';
  if (clean.length > 260) {
    return `${clean.slice(0, 220).trimEnd()} … (${clean.length} ký tự)`;
  }
  return clean;
}

function escapeCString(str) {
  return String(str).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/**
 * Append a transparent batch test harness AT THE BOTTOM of the student's code.
 * - Because it is appended AFTER the student's code, GCC compile error line numbers match the editor 1-to-1.
 * - Compiles ONCE instead of N times, running every test case inside an isolated fork() + chdir() sandbox!
 */
function buildBatchSource(studentCode, testCases) {
  const L = [
    '',
    '/* === ELT3296 SINGLE-COMPILE BATCH SANDBOX HARNESS === */',
    '#include <fcntl.h>',
    '#include <unistd.h>',
    '#include <sys/stat.h>',
    '#include <sys/wait.h>',
    '#include <stdio.h>',
    '#include <stdlib.h>',
    '#include <string.h>',
    '',
    'static void __elt_write_file(const char *path, const unsigned char *data, size_t len, int mode) {',
    '  int fd = open(path, O_WRONLY | O_CREAT | O_TRUNC, mode ? mode : 0644);',
    '  if (fd >= 0) {',
    '    size_t off = 0;',
    '    while (off < len) {',
    '      ssize_t w = write(fd, data + off, len - off);',
    '      if (w <= 0) break;',
    '      off += (size_t)w;',
    '    }',
    '    close(fd);',
    '    if (mode) chmod(path, mode);',
    '  }',
    '}',
    '',
    'static void __elt_write_repeat(const char *path, const unsigned char *unit, size_t ulen, int count, int mode) {',
    '  int fd = open(path, O_WRONLY | O_CREAT | O_TRUNC, mode ? mode : 0644);',
    '  if (fd >= 0) {',
    '    for (int r = 0; r < count; r++) {',
    '      size_t off = 0;',
    '      while (off < ulen) {',
    '        ssize_t w = write(fd, unit + off, ulen - off);',
    '        if (w <= 0) break;',
    '        off += (size_t)w;',
    '      }',
    '    }',
    '    close(fd);',
    '    if (mode) chmod(path, mode);',
    '  }',
    '}',
    '',
    'static int __elt_check_repeat(int fd, const unsigned char *unit, size_t ulen, int count) {',
    '  unsigned char *buf = (unsigned char*)malloc(ulen ? ulen : 1);',
    '  if (!buf) return 0;',
    '  int ok = 1;',
    '  for (int r = 0; r < count && ok; r++) {',
    '    size_t got = 0;',
    '    while (got < ulen) {',
    '      ssize_t n = read(fd, buf + got, ulen - got);',
    '      if (n <= 0) { ok = 0; break; }',
    '      got += (size_t)n;',
    '    }',
    '    if (ok && memcmp(buf, unit, ulen) != 0) ok = 0;',
    '  }',
    '  free(buf);',
    '  return ok;',
    '}',
    '',
    '__attribute__((constructor)) static void __elt_batch_runner(void) {',
    '  if (getenv("__ELT_CHILD_RUN")) return;',
    '  setenv("__ELT_CHILD_RUN", "1", 1);',
    '  char __base[1024];',
    '  if (!getcwd(__base, sizeof(__base))) strcpy(__base, ".");',
  ];

  testCases.forEach((tc, idx) => {
    const dirName = `__elt_tc_${idx}`;
    const stdinBytes = toByteArray({ text: tc.stdin || '' });
    L.push(`  {`);
    L.push(`    chdir(__base);`);
    L.push(`    mkdir("${dirName}", 0755);`);
    L.push(`    chdir("${dirName}");`);

    if (tc.setup?.dirs?.length) {
      for (const d of tc.setup.dirs) {
        L.push(`    mkdir("${escapeCString(d)}", 0755);`);
      }
    }
    if (tc.setup?.files?.length) {
      tc.setup.files.forEach((f, fIdx) => {
        const mode = f.mode ? `0${f.mode.toString(8)}` : '0';
        if ((typeof f.repeatText === 'string' || Array.isArray(f.repeatBytes)) && f.repeatCount > 0) {
          const unit = Array.isArray(f.repeatBytes) ? f.repeatBytes : [...new TextEncoder().encode(f.repeatText)];
          L.push(`    static const unsigned char __sfu_${idx}_${fIdx}[] = {${unit.join(',')}};`);
          L.push(`    __elt_write_repeat("${escapeCString(f.path)}", __sfu_${idx}_${fIdx}, ${unit.length}, ${f.repeatCount}, ${mode});`);
        } else {
          const b = toByteArray(f);
          if (b.length > 0) {
            L.push(`    static const unsigned char __sf_${idx}_${fIdx}[] = {${b.join(',')}};`);
            L.push(`    __elt_write_file("${escapeCString(f.path)}", __sf_${idx}_${fIdx}, ${b.length}, ${mode});`);
          } else {
            L.push(`    __elt_write_file("${escapeCString(f.path)}", (const unsigned char*)"", 0, ${mode});`);
          }
        }
      });
    }

    if (stdinBytes.length > 0) {
      L.push(`    static const unsigned char __in_${idx}[] = {${stdinBytes.join(',')}};`);
      L.push(`    __elt_write_file("../__elt_in_${idx}.tmp", __in_${idx}, ${stdinBytes.length}, 0644);`);
    } else {
      L.push(`    __elt_write_file("../__elt_in_${idx}.tmp", (const unsigned char*)"", 0, 0644);`);
    }

    L.push(`    int __op[2]; pipe(__op);`);
    L.push(`    fflush(stdout); fflush(stderr);`);
    L.push(`    pid_t __pid = fork();`);
    L.push(`    if (__pid == 0) {`);
    L.push(`      int __ifd = open("../__elt_in_${idx}.tmp", O_RDONLY);`);
    L.push(`      if (__ifd >= 0) { dup2(__ifd, STDIN_FILENO); close(__ifd); }`);
    L.push(`      dup2(__op[1], STDOUT_FILENO);`);
    L.push(`      close(__op[0]); close(__op[1]);`);
    L.push(`      alarm(4);`);
    L.push(`      return;`);
    L.push(`    }`);
    L.push(`    close(__op[1]);`);
    L.push(`    printf("__ELT_TC_START_%d__\\n", ${idx});`);
    L.push(`    fflush(stdout);`);
    L.push(`    char __rb[4096]; ssize_t __rn;`);
    L.push(`    while ((__rn = read(__op[0], __rb, sizeof(__rb))) > 0) {`);
    L.push(`      ssize_t __wo = 0; while (__wo < __rn) { ssize_t __ww = write(STDOUT_FILENO, __rb + __wo, (size_t)(__rn - __wo)); if (__ww <= 0) break; __wo += __ww; }`);
    L.push(`    }`);
    L.push(`    close(__op[0]);`);
    L.push(`    int __st = 0; waitpid(__pid, &__st, 0);`);
    L.push(`    int __ec = WIFEXITED(__st) ? WEXITSTATUS(__st) : -1;`);
    L.push(`    int __sg = WIFSIGNALED(__st) ? WTERMSIG(__st) : 0;`);

    if (tc.checkFile) {
      const cf = tc.checkFile;
      const isRep = (typeof cf.repeatText === 'string' || Array.isArray(cf.repeatBytes)) && cf.repeatCount > 0;
      const unitB = isRep ? (Array.isArray(cf.repeatBytes) ? cf.repeatBytes : [...new TextEncoder().encode(cf.repeatText)]) : [];
      const expB = isRep ? [] : toByteArray(cf);
      const totalLen = isRep ? unitB.length * cf.repeatCount : expB.length;
      L.push(`    int __fok = 0; char __fmsg[64] = "missing";`);
      L.push(`    int __cfd = open("${escapeCString(cf.path)}", O_RDONLY);`);
      L.push(`    if (__cfd >= 0) {`);
      L.push(`      struct stat __cst; fstat(__cfd, &__cst);`);
      L.push(`      if ((long long)__cst.st_size != ${totalLen}) {`);
      L.push(`        snprintf(__fmsg, sizeof(__fmsg), "size=%lld_expected=${totalLen}", (long long)__cst.st_size);`);
      L.push(`      } else {`);
      if (isRep) {
        L.push(`        static const unsigned char __cexp_u_${idx}[] = {${unitB.join(',')}};`);
        L.push(`        if (__elt_check_repeat(__cfd, __cexp_u_${idx}, ${unitB.length}, ${cf.repeatCount})) { __fok = 1; strcpy(__fmsg, "ok"); }`);
        L.push(`        else strcpy(__fmsg, "content_mismatch");`);
      } else if (expB.length > 0) {
        L.push(`        static const unsigned char __cexp_${idx}[] = {${expB.join(',')}};`);
        L.push(`        unsigned char *__cgot = (unsigned char*)malloc(${expB.length});`);
        L.push(`        size_t __got = 0; while (__cgot && __got < ${expB.length}) { ssize_t __cn = read(__cfd, __cgot + __got, ${expB.length} - __got); if (__cn <= 0) break; __got += (size_t)__cn; }`);
        L.push(`        if (__cgot && __got == ${expB.length} && memcmp(__cgot, __cexp_${idx}, ${expB.length}) == 0) { __fok = 1; strcpy(__fmsg, "ok"); }`);
        L.push(`        else strcpy(__fmsg, "content_mismatch");`);
        L.push(`        free(__cgot);`);
      } else {
        L.push(`        __fok = 1; strcpy(__fmsg, "ok");`);
      }
      L.push(`      }`);
      L.push(`      close(__cfd);`);
      L.push(`    }`);
      L.push(`    printf("\\n__ELT_TC_END_%d__:%d:%d:%d:%s\\n", ${idx}, __ec, __sg, __fok, __fmsg);`);
    } else {
      L.push(`    printf("\\n__ELT_TC_END_%d__:%d:%d:1:ok\\n", ${idx}, __ec, __sg);`);
    }
    L.push(`    fflush(stdout);`);
    L.push(`  }`);
  });

  L.push('  _exit(0);');
  L.push('}');
  return `${studentCode}\n${L.join('\n')}\n`;
}

function toBase64Utf8(str) {
  const bytes = new TextEncoder().encode(String(str || ''));
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function fromBase64Utf8(b64) {
  if (!b64) return '';
  const bin = atob(String(b64).replace(/\s+/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

function stripAnsi(str) {
  return String(str || '').replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');
}

async function runViaGodbolt(source, signal) {
  const res = await fetch('https://godbolt.org/api/compiler/cg142/compile', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      source,
      options: {
        userArguments: '-O0 -std=gnu11 -pthread -lm',
        executeParameters: { args: [], stdin: '' },
        compilerOptions: { executorRequest: true },
        filters: { execute: true },
      },
      lang: 'c',
    }),
    signal,
  });
  if (!res.ok) throw new Error(`Godbolt HTTP ${res.status}`);
  const data = await res.json();
  const buildCode = Number(data.buildResult?.code ?? 0);
  if (buildCode !== 0 || !data.didExecute) {
    const rawErr = (data.buildResult?.stderr || data.stderr || [])
      .map((x) => x.text || '')
      .join('\n');
    const cleanErr = stripAnsi(rawErr).trim();
    if (cleanErr || buildCode !== 0) {
      return {
        engine: 'Compiler Explorer GCC 14',
        compileError: cleanErr || 'Compilation Error',
        stdout: '',
        stderr: '',
      };
    }
    throw new Error('Godbolt did not execute binary');
  }
  const stdout = (data.stdout || []).map((x) => x.text ?? '').join('\n');
  const stderr = (data.stderr || []).map((x) => x.text ?? '').join('\n');
  return {
    engine: 'Compiler Explorer GCC 14',
    compileError: '',
    stdout,
    stderr,
    exitCode: Number(data.code ?? 0),
  };
}

async function runViaWandbox(source, signal) {
  const res = await fetch('https://wandbox.org/api/compile.json', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      compiler: 'gcc-head-c',
      code: source,
      stdin: '',
      'compiler-option-raw': '-O0\n-std=gnu11\n-pthread\n-lm',
    }),
    signal,
  });
  if (!res.ok) throw new Error(`Wandbox HTTP ${res.status}`);
  const data = await res.json();
  const compileErr = (data.compiler_error || '').trim();
  const exitStatus = data.status;

  if (compileErr && (!data.program_output || /error:/i.test(compileErr))) {
    return { engine: 'Wandbox GCC', compileError: compileErr, stdout: '', stderr: '' };
  }
  return {
    engine: 'Wandbox GCC',
    compileError: '',
    stdout: data.program_output || '',
    stderr: data.program_error || '',
    exitCode: Number(exitStatus ?? 0),
  };
}

async function runViaJudge0Endpoint(baseUrl, languageId, engineLabel, source, signal) {
  const res = await fetch(`${baseUrl}/submissions/?base64_encoded=true&wait=true`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      source_code: toBase64Utf8(source),
      language_id: languageId,
      stdin: '',
      compiler_options: '-O0 -std=gnu11 -pthread -lm',
    }),
    signal,
  });
  if (!res.ok) throw new Error(`${engineLabel} HTTP ${res.status}`);
  const data = await res.json();
  const compileOut = fromBase64Utf8(data.compile_output);
  if (data.status?.id === 6) {
    return { engine: engineLabel, compileError: compileOut || 'Compilation Error', stdout: '', stderr: '' };
  }
  if (data.status?.id === 13) {
    throw new Error(`${engineLabel} Internal Error`);
  }
  return {
    engine: engineLabel,
    compileError: '',
    stdout: fromBase64Utf8(data.stdout),
    stderr: fromBase64Utf8(data.stderr),
    exitCode: data.status?.id === 3 ? 0 : 1,
  };
}

async function compileAndRunBatch(source, { needsFullLinux = false } = {}) {
  // 4-Engine Tiered Failover Race (Godbolt GCC 14 + Judge0 CE -> automatic fallback to Judge0 Extra-CE + Wandbox):
  // - Godbolt's minimal nsjail lacks /usr/bin/* utilities (wc) AND caps pids.max at ~12 tasks total,
  //   which causes valid exec*()/fork()/pthread_create() programs (e.g. CR-11 k=16, CR-13 wc, CR-21 k=12) to fail.
  // - Whenever student code calls exec*(), fork(), or pthread_create(), we skip Godbolt and race
  //   Judge0 CE + Wandbox in Wave 1 (both support full /usr/bin/* and 20+ concurrent procs/threads),
  //   with Judge0 Extra-CE in Wave 2.
  // - First server to respond wins immediately and cancels all remaining requests.
  const controllers = [new AbortController(), new AbortController(), new AbortController(), new AbortController()];
  const abortOthers = (keepIdx) => {
    controllers.forEach((ac, i) => {
      if (i !== keepIdx) {
        try { ac.abort(); } catch { /* ignore */ }
      }
    });
  };
  const globalTimer = setTimeout(() => {
    controllers.forEach((ac) => {
      try { ac.abort(); } catch { /* ignore */ }
    });
  }, 22000);

  const errors = [];
  let settled = false;

  const launch = (idx, label, fn) =>
    fn(source, controllers[idx].signal).then(
      (result) => {
        if (!settled) {
          settled = true;
          abortOthers(idx);
        }
        return result;
      },
      (err) => {
        const msg = err?.name === 'AbortError' ? 'Timeout' : err?.message || 'Lỗi mạng';
        errors.push(`${label}: ${msg}`);
        throw err;
      }
    );

  try {
    const pJudge0 = launch(1, 'Judge0', (s, sig) =>
      runViaJudge0Endpoint('https://ce.judge0.com', 50, 'Judge0 GCC', s, sig)
    );
    const wave1 = needsFullLinux
      ? Promise.any([pJudge0, launch(3, 'Wandbox', runViaWandbox)])
      : Promise.any([launch(0, 'Godbolt', runViaGodbolt), pJudge0]);

    // Trigger backup wave if Wave 1 doesn't finish in 4s OR fails immediately (e.g., 429 / ISP block)
    const wave2Trigger = new Promise((resolve) => {
      const t = setTimeout(resolve, 4000);
      wave1.then(
        () => {
          clearTimeout(t);
          resolve();
        },
        () => {
          clearTimeout(t);
          resolve();
        }
      );
    });

    const wave2 = wave2Trigger.then(() => {
      if (settled) throw new Error('Already settled');
      const pExtra = launch(2, 'Judge0-Extra', (s, sig) =>
        runViaJudge0Endpoint('https://extra-ce.judge0.com', 1, 'Judge0 Clang C11', s, sig)
      );
      if (needsFullLinux) return pExtra;
      const pWandbox = launch(3, 'Wandbox', runViaWandbox);
      return Promise.any([pExtra, pWandbox]);
    });

    return await Promise.any([wave1, wave2]);
  } catch {
    const summary = errors.length ? errors.join(' | ') : 'Không có kết nối Internet hoặc bị tường lửa chặn';
    throw new Error(summary);
  } finally {
    clearTimeout(globalTimer);
  }
}

function normalizeOut(s) {
  return String(s || '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trimEnd())
    .join('\n')
    .trim();
}

function signalLabel(sig) {
  if (sig === 14) return 'TIME LIMIT EXCEEDED (SIGALRM)';
  if (sig === 11) return 'SEGMENTATION FAULT (SIGSEGV)';
  if (sig === 9) return 'KILLED (SIGKILL)';
  if (sig === 6) return 'ABORTED (SIGABRT)';
  if (sig === 8) return 'FLOATING POINT ERROR (SIGFPE)';
  return sig ? `SIGNAL ${sig}` : '';
}

/**
 * Compile ONCE and run student's C11 code against ALL test cases (Sample + Hidden) in a single HTTP round-trip!
 */
export async function runRealTestSuite(studentCode, testCases, onProgress) {
  const t0 = Date.now();
  if (onProgress) onProgress(1, testCases.length, `Biên dịch 1 lần & chạy đồng loạt ${testCases.length} test case…`);

  const batchSource = buildBatchSource(studentCode, testCases);
  const needsFullLinux = /\b(?:exec(?:l|le|lp|v|vp|ve|vpe)|fork|pthread_create)\s*\(/.test(String(studentCode || ''));
  const run = await compileAndRunBatch(batchSource, { needsFullLinux });
  const elapsedMs = Date.now() - t0;

  if (run.compileError) {
    return {
      engine: run.engine,
      elapsedMs,
      compileError: run.compileError,
      passed: 0,
      total: testCases.length,
      results: [],
    };
  }

  const rawOut = run.stdout || '';
  const results = testCases.map((tc, idx) => {
    const startTag = `__ELT_TC_START_${idx}__\n`;
    const endRe = new RegExp(`\\n__ELT_TC_END_${idx}__:(-?\\d+):(\\d+):(\\d+):([^\\n]*)`);
    const sPos = rawOut.indexOf(startTag);
    let actualRaw = '';
    let exitCode = 1;
    let sigNum = 0;
    let fileOk = true;
    let fileFailReason = '';

    if (sPos !== -1) {
      const afterStart = rawOut.slice(sPos + startTag.length);
      const m = afterStart.match(endRe);
      if (m) {
        actualRaw = afterStart.slice(0, m.index);
        exitCode = Number(m[1]);
        sigNum = Number(m[2]);
        fileOk = m[3] === '1';
        fileFailReason = fileOk ? '' : m[4] || 'Tệp đích chưa khớp';
      }
    }

    const actual = normalizeOut(actualRaw);
    const expected = normalizeOut(tc.expected);
    const stdoutMatch = tc.expectedRegex ? new RegExp(tc.expectedRegex).test(actual) : actual === expected;
    const sigText = signalLabel(sigNum);
    const crashed = sigNum !== 0 || exitCode !== 0;
    const ok = !crashed && stdoutMatch && fileOk;

    return {
      name: tc.name,
      hidden: Boolean(tc.hidden),
      ok,
      status: sigNum === 14 ? 'QUÁ THỜI GIAN' : crashed ? 'RUNTIME ERROR' : ok ? 'PASS' : !stdoutMatch ? 'SAI STDOUT' : 'SAI TỆP ĐÍCH',
      stdin: formatStdinPreview(tc.stdin),
      setupSummary: buildSetupSummary(tc),
      checkFileSummary: buildCheckFileSummary(tc),
      expected,
      actual,
      fileFailReason,
      signal: sigText,
      hint: tc.hint || '',
    };
  });

  return {
    engine: run.engine,
    elapsedMs,
    compileError: '',
    passed: results.filter((r) => r.ok).length,
    total: results.length,
    results,
  };
}
