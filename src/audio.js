// POS Web Audio Synthesizer - Realistic Retail POS Feedback
class SoundFX {
  constructor() {
    this.ctx = null;
    this.outputNode = null;
    this.muted = false;
  }

  init() {
    if (!this.ctx) {
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      if (AudioContext) {
        this.ctx = new AudioContext();
        if (typeof this.ctx.createDynamicsCompressor === 'function') {
          try {
            const limiter = this.ctx.createDynamicsCompressor();
            const now = this.ctx.currentTime || 0;
            limiter.threshold?.setValueAtTime?.(-1.5, now);
            limiter.knee?.setValueAtTime?.(0, now);
            limiter.ratio?.setValueAtTime?.(20, now);
            limiter.attack?.setValueAtTime?.(0.001, now);
            limiter.release?.setValueAtTime?.(0.05, now);
            limiter.connect(this.ctx.destination);
            this.outputNode = limiter;
          } catch (_) {
            this.outputNode = this.ctx.destination;
          }
        } else {
          this.outputNode = this.ctx.destination;
        }
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume();
    }
  }

  _getOutput() {
    return this.outputNode || this.ctx?.destination;
  }

  beep() {
    if (this.muted) return;
    this.init();
    if (!this.ctx) return;

    try {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(2100, this.ctx.currentTime);
      gain.gain.setValueAtTime(0.95, this.ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, this.ctx.currentTime + 0.08);

      osc.connect(gain);
      gain.connect(this._getOutput());
      osc.start();
      osc.stop(this.ctx.currentTime + 0.08);
    } catch (e) {
      // Audio context might be restricted before interaction
    }
  }

  success() {
    if (this.muted) return;
    this.init();
    if (!this.ctx) return;

    try {
      const now = this.ctx.currentTime;
      [1046.5, 1318.5, 1567.98].forEach((freq, i) => {
        const osc = this.ctx.createOscillator();
        const gain = this.ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, now + i * 0.07);
        gain.gain.setValueAtTime(0.85, now + i * 0.07);
        gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.07 + 0.15);
        osc.connect(gain);
        gain.connect(this._getOutput());
        osc.start(now + i * 0.07);
        osc.stop(now + i * 0.07 + 0.16);
      });
    } catch (e) {}
  }

  keypad() {
    if (this.muted) return;
    this.init();
    if (!this.ctx) return;

    try {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(800, this.ctx.currentTime);
      gain.gain.setValueAtTime(0.65, this.ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, this.ctx.currentTime + 0.03);
      osc.connect(gain);
      gain.connect(this._getOutput());
      osc.start();
      osc.stop(this.ctx.currentTime + 0.03);
    } catch (e) {}
  }

  alert() {
    if (this.muted) return;
    this.init();
    if (!this.ctx) return;

    try {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(320, this.ctx.currentTime);
      gain.gain.setValueAtTime(0.90, this.ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, this.ctx.currentTime + 0.25);
      osc.connect(gain);
      gain.connect(this._getOutput());
      osc.start();
      osc.stop(this.ctx.currentTime + 0.25);
    } catch (e) {}
  }

  chime() {
    if (this.muted) return;
    this.init();
    if (!this.ctx) return;

    try {
      const now = this.ctx.currentTime;
      [523.25, 659.25, 783.99, 1046.5].forEach((freq, i) => {
        const osc = this.ctx.createOscillator();
        const gain = this.ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + i * 0.1);
        gain.gain.setValueAtTime(0.75, now + i * 0.1);
        gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.1 + 0.35);
        osc.connect(gain);
        gain.connect(this._getOutput());
        osc.start(now + i * 0.1);
        osc.stop(now + i * 0.1 + 0.35);
      });
    } catch (e) {}
  }

  win() {
    this.success();
  }
}

export const sfx = new SoundFX();

function formatVoiceCountPhrase(count, singularNoun, pluralNoun) {
  const n = Math.max(0, Number(count) || 0);
  if (n === 0) return `zero ${pluralNoun}`;
  if (n === 1) return `1 ${singularNoun}`;
  return `${n} ${pluralNoun}`;
}

// -------------------------------------------------------------
// Voice Guidance Speech Engine (HTML5 Web Speech API)
// -------------------------------------------------------------
class VoiceGuide {
  constructor() {
    this.enabled = true;
    this.voice = null;
    this.isSpeakingError = false;
    this._activePriority = 'normal';
    this._speechGen = 0;
    this._errorFallbackTimer = null;
    this._batchDepth = 0;
    this._batchCandidate = null;
    this.init();
  }

  init() {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      const loadVoices = () => {
        const voices = window.speechSynthesis.getVoices();
        this.voice = voices.find(v => v.lang.startsWith('en') && (v.name.includes('Natural') || v.name.includes('Google') || v.name.includes('Samantha') || v.name.includes('David') || v.name.includes('Zira'))) || voices.find(v => v.lang.startsWith('en')) || null;
      };
      loadVoices();
      if (window.speechSynthesis.onvoiceschanged !== undefined) {
        window.speechSynthesis.onvoiceschanged = loadVoices;
      }
    }
  }

  _priorityRank(priority) {
    if (priority === 'error') return 2;
    if (priority === 'help') return 1;
    return 0;
  }

  beginScanVoiceBatch() {
    this._batchDepth += 1;
    if (this._batchDepth === 1) {
      this._batchCandidate = null;
    }
  }

  endScanVoiceBatch() {
    if (this._batchDepth <= 0) {
      this._batchDepth = 0;
      this._batchCandidate = null;
      return;
    }
    this._batchDepth -= 1;
    if (this._batchDepth === 0 && this._batchCandidate) {
      const chosen = this._batchCandidate;
      this._batchCandidate = null;
      this.speak(chosen.text, chosen.rate, chosen.options);
    }
  }

  speak(text, rate = 0.95, options = {}) {
    if (!this.enabled || typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const priority = options?.priority === 'error' ? 'error' : (options?.priority === 'help' ? 'help' : 'normal');
    const appendList = Array.isArray(options?.append) ? options.append : [];

    if (this._batchDepth > 0) {
      const nextRank = this._priorityRank(priority);
      const curRank = this._batchCandidate ? this._priorityRank(this._batchCandidate.options?.priority) : -1;
      if (nextRank >= curRank) {
        this._batchCandidate = { text, rate, options: { ...options, priority } };
      }
      return;
    }

    try {
      const synth = window.speechSynthesis;
      if (this.isSpeakingError && !synth.speaking) {
        this.isSpeakingError = false;
      }
      if (priority !== 'error' && this.isSpeakingError && synth.speaking) {
        return;
      }
      synth.cancel();
      const rawItems = [...(Array.isArray(text) ? text : [text]), ...appendList];
      const phrases = rawItems
        .map(p => String(p ?? '').replace(/[#\$]/g, '').replace(/\s{2,}/g, ' ').trim())
        .filter(Boolean);
      if (phrases.length === 0) return;

      const gen = ++this._speechGen;
      if (this._errorFallbackTimer) {
        clearTimeout(this._errorFallbackTimer);
        this._errorFallbackTimer = null;
      }
      this._activePriority = priority;
      this.isSpeakingError = (priority === 'error');
      if (this.isSpeakingError) {
        const estMs = Math.max(3000, Math.min(8000, phrases.join(' ').length * 90 + 1200));
        this._errorFallbackTimer = setTimeout(() => {
          if (this._speechGen === gen) {
            this.isSpeakingError = false;
            this._errorFallbackTimer = null;
          }
        }, estMs);
      }

      phrases.forEach((phrase, idx) => {
        const utt = new SpeechSynthesisUtterance(phrase);
        utt.lang = 'en-US';
        if (this.voice) utt.voice = this.voice;
        utt.volume = 1.0;
        utt.rate = rate;
        utt.pitch = 1.0;
        if (idx === phrases.length - 1) {
          const done = () => {
            if (this._speechGen === gen) {
              if (this._errorFallbackTimer) {
                clearTimeout(this._errorFallbackTimer);
                this._errorFallbackTimer = null;
              }
              this.isSpeakingError = false;
            }
          };
          utt.onend = done;
          utt.onerror = done;
        }
        synth.speak(utt);
      });
    } catch (e) {
      console.warn('Speech synthesis error:', e);
    }
  }

  speakError(text, rate = 0.95, options = {}) {
    this.speak(text, rate, { ...(options || {}), priority: 'error' });
  }

  speakHelp(text, rate = 0.95, options = {}) {
    this.speak(text, rate, { ...(options || {}), priority: 'help' });
  }

  speakStartScanning() {
    this.speak("Start scanning barcode", 0.95);
  }

  speakScanning() {
    this.speak("Scanning", 0.95);
  }

  speakRescan() {
    this.speak("Rescan barcode", 0.95);
  }

  speakDuplicateError() {
    this.speakError("Technical error. This pack has been scanned.", 0.95);
  }

  speakInventoryUpdated() {
    this.speak("Inventory updated", 0.95);
  }

  speakBoxPrompt() {
    this.speak("Box number", 0.95);
  }

  speakBoxNumber(boxNum = 62) {
    this.speak(`Box number ${boxNum}`, 0.95);
  }

  speakEmptySlot() {
    this.speak("Some boxes are empty. Please check them.", 0.95);
  }

  speakReport() {
    this.speak("Report", 0.95);
  }

  speakUpdateInventory() {
    this.speak("Update inventory", 0.95);
  }

  speakTicket() {
    this.speak("Please check this ticket.", 0.95);
  }

  speakEmptySlotCheck(activations, emptySlots, unscannedBoxes = 0, unscannedBoxNumbers = []) {
    // Queue separate utterances so TTS engines pause naturally and never run counts together.
    const phrases = [
      `You have ${formatVoiceCountPhrase(activations, 'new book', 'new books')},`,
      `${formatVoiceCountPhrase(emptySlots, 'empty box', 'empty boxes')},`,
      `and ${formatVoiceCountPhrase(unscannedBoxes, 'box not scanned', 'boxes not scanned')}.`
    ];
    const nums = Array.isArray(unscannedBoxNumbers)
      ? unscannedBoxNumbers.map(n => Number(n)).filter(n => Number.isFinite(n) && n > 0)
      : [];
    if (Number(unscannedBoxes) > 0 && nums.length > 0) {
      if (nums.length === 1) {
        phrases.push(`Box ${nums[0]} is not scanned yet.`);
      } else if (nums.length <= 3) {
        phrases.push(`${nums.length} boxes left: ${nums.map(n => `box ${n}`).join(', ')}.`);
      } else {
        phrases.push(`${nums.length} boxes left. First, box ${nums[0]}.`);
      }
    }
    this.speak(phrases, 0.95);
  }

  speakMissedTicketFixed() {
    this.speak("Missed ticket is fixed.", 0.95);
  }

  speakReadyToSell(boxNum = 63) {
    this.speak(`Box number ${boxNum} ready to sell.`, 0.95);
  }

  speakBye() {
    this.speak("Bye", 0.95);
  }
}

export const voice = new VoiceGuide();

