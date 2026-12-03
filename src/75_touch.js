'use strict';
/* ============================================================
   75_touch.js — on-screen touch controls for phones / tablets
   - Shown only on touch devices (or with ?touch=1 for testing).
   - Each button presses a real key code into F1.Input, so physics,
     camera and pause logic need no changes.
   - Left thumb: steer ◀ ▶.  Right thumb: GAS / BRAKE.  Top: CAM, PAUSE.
   ============================================================ */
(function () {
  F1.TouchControls = {
    /* Auto-detect: show only when the device's MAIN input is a finger
       (phones/tablets). Touchscreen laptops have a mouse/trackpad as their
       primary pointer, so they stay hidden. Re-checked live, so a tablet
       that gets a keyboard/trackpad attached hides them automatically.
       ?touch=1 forces on, ?touch=0 forces off. */
    _mq: null,
    shouldShow() {
      if (/[?&]touch=1\b/.test(location.search)) return true;
      if (/[?&]touch=0\b/.test(location.search)) return false;
      if (!window.matchMedia) return false;
      if (!this._mq) {
        this._mq = {
          coarse: window.matchMedia('(pointer: coarse)'),
          hover: window.matchMedia('(hover: hover)'),
        };
      }
      return this._mq.coarse.matches && !this._mq.hover.matches;
    },

    attach(input, isRacing) {
      const css = document.createElement('style');
      css.textContent = `
        #f1touch { position: fixed; inset: 0; z-index: 55; pointer-events: none;
          user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; }
        #f1touch.hidden { display: none; }
        #f1touch .tb { position: absolute; pointer-events: auto; touch-action: none;
          display: flex; align-items: center; justify-content: center;
          font: 900 15px Segoe UI, Arial, sans-serif; letter-spacing: 2px; color: #eef1f5;
          background: rgba(8,12,18,0.42); border: 2px solid rgba(238,241,245,0.35);
          border-radius: 50%; backdrop-filter: blur(2px); -webkit-backdrop-filter: blur(2px); }
        #f1touch .tb.on { background: rgba(0,210,190,0.45); border-color: #00d2be; }
        #f1touch .steer { width: 92px; height: 92px; bottom: 26px; font-size: 30px; }
        #f1touch .left  { left: 22px; }
        #f1touch .right { left: 128px; }
        #f1touch .gas   { width: 104px; height: 104px; right: 22px; bottom: 96px; border-color: rgba(60,220,120,0.6); }
        #f1touch .brake { width: 86px; height: 86px; right: 136px; bottom: 26px; border-color: rgba(240,70,70,0.6); }
        #f1touch .small { width: 58px; height: 38px; border-radius: 8px; font-size: 12px; top: 64px; }
        #f1touch .cam   { right: 18px; }
        #f1touch .pause { right: 86px; }
        @media (max-height: 420px) {
          #f1touch .steer { width: 78px; height: 78px; bottom: 16px; }
          #f1touch .right { left: 110px; }
          #f1touch .gas { width: 90px; height: 90px; bottom: 80px; }
          #f1touch .brake { width: 74px; height: 74px; right: 120px; bottom: 16px; }
        }`;
      document.head.appendChild(css);

      const root = document.createElement('div');
      root.id = 'f1touch';
      const buttons = [
        ['left steer', '◀', 'ArrowLeft', true],
        ['right steer', '▶', 'ArrowRight', true],
        ['gas', 'GAS', 'ArrowUp', true],
        ['brake', 'BRAKE', 'ArrowDown', true],
        ['small cam', 'CAM', 'KeyC', false],
        ['small pause', 'II', 'KeyP', false],
      ];
      for (const [cls, label, code, hold] of buttons) {
        const b = document.createElement('div');
        b.className = 'tb ' + cls;
        b.textContent = label;
        const ids = new Set();
        const down = (e) => {
          e.preventDefault();
          ids.add(e.pointerId);
          try { b.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
          if (ids.size === 1) {
            input.pressed.add(code);
            if (hold) input.keys.add(code);
            b.classList.add('on');
          }
        };
        const up = (e) => {
          ids.delete(e.pointerId);
          if (ids.size === 0) {
            input.keys.delete(code);
            b.classList.remove('on');
          }
        };
        b.addEventListener('pointerdown', down);
        b.addEventListener('pointerup', up);
        b.addEventListener('pointercancel', up);
        b.addEventListener('lostpointercapture', up);
        b.addEventListener('contextmenu', e => e.preventDefault());
        root.appendChild(b);
      }
      document.body.appendChild(root);

      // only show while actually driving (menus/pause use their own buttons)
      const tick = () => {
        root.classList.toggle('hidden', !isRacing() || !this.shouldShow());
        requestAnimationFrame(tick);
      };
      tick();
      return root;
    },
  };
})();
