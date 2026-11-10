// Windows GPU-backed headless Edge can stall RAF while JS timers keep running.
// Software rendering retains normal actionability, RAF, CSP and security checks.
exports.stableFrameArgs=args=>process.platform==='win32'?[...args,'--disable-gpu']:[...args];
