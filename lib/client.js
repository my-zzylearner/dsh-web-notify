window.__ModuleLoader__.load({
	id: "dsh-web-notify",
	factory: () => {
		var module = { exports: {} };
		var exports = module.exports;

		/** Services required by this plugin: session status facts and the session list. */
		const inject = [
			"uiSession",
			"sessions"
		];

		const hasDocument = typeof document === "object" && document !== null;
		const hasNotification = typeof Notification !== "undefined";
		const hasAudioContext = typeof AudioContext !== "undefined" || typeof webkitAudioContext !== "undefined";

		/** Short zh strings (personal plugin; the UI language is Chinese). */
		const TEXT = {
			bannerTitle: "开启 DSH 桌面通知",
			bannerBody: "回复完成或需要你回答时弹窗 + 响铃提醒",
			bannerAction: "开启",
			bannerDismiss: "暂不",
			doneTitle: "DSH 回复完成",
			doneBody: "本轮回复已结束，点击查看",
			questionTitle: "DSH 等待你的输入",
			approvalBody: "等待批准：",
			planBody: "等待计划评审",
			questionBody: "有一个问题需要你回答",
			testTitle: "DSH 通知测试",
			testBody: "通知与提示音工作正常 ✔"
		};

		/** Ring buffer of recent alert events for console/window diagnostics. */
		const recentEvents = [];
		function recordEvent(kind, detail) {
			recentEvents.push({ time: new Date().toISOString(), kind, detail });
			if (recentEvents.length > 12) recentEvents.shift();
			try {
				console.info(`[dsh-web-notify] ${kind}: ${detail}`);
			} catch {}
		}

		/**
		 * Describe one pending interaction object published by uiSession.
		 * @param pending - interaction value from the session status row.
		 * @returns human text, or null when the shape is unknown.
		 */
		function describeInteraction(pending) {
			if (pending === null || pending === undefined) return null;
			if (typeof pending.toolName === "string" && pending.toolName !== "") return `${TEXT.approvalBody}${pending.toolName}`;
			if (pending.kind === "plan-review") return TEXT.planBody;
			return TEXT.questionBody;
		}

		/** Audio plumbing: one lazily created context, unlocked by the first user gesture. */
		let audioContext;
		function ensureAudioContext() {
			if (!hasAudioContext || audioContext !== undefined) return audioContext;
			try {
				audioContext = new (typeof AudioContext !== "undefined" ? AudioContext : webkitAudioContext)();
			} catch {
				audioContext = null;
			}
			return audioContext;
		}
		/** Try to resume a suspended context; returns the (possibly pending) state. */
		function audioState() {
			const context = ensureAudioContext();
			if (context === null || context === undefined) return "unavailable";
			if (context.state === "suspended") {
				try {
					context.resume().catch(() => {});
				} catch {}
			}
			return context.state;
		}
		/** Play a soft two-tone chime; silently skipped when audio is still locked. */
		function chime() {
			const context = ensureAudioContext();
			if (context === null || context === undefined) return;
			if (context.state !== "running") {
				try {
					context.resume().then(() => {
						if (context.state === "running") chime();
					}, () => {});
				} catch {}
				return;
			}
			try {
				const base = context.currentTime;
				const tone = (frequency, start, duration) => {
					const oscillator = context.createOscillator();
					const gain = context.createGain();
					oscillator.type = "sine";
					oscillator.frequency.value = frequency;
					gain.gain.setValueAtTime(0.0001, base + start);
					gain.gain.exponentialRampToValueAtTime(0.22, base + start + 0.02);
					gain.gain.exponentialRampToValueAtTime(0.0001, base + start + duration);
					oscillator.connect(gain);
					gain.connect(context.destination);
					oscillator.start(base + start);
					oscillator.stop(base + start + duration + 0.05);
				};
				tone(880, 0, 0.16);
				tone(1318.5, 0.18, 0.28);
			} catch {}
		}

		/** Title flashing while the page is hidden; stops on focus or visibility. */
		let titleTimer;
		let titleBase;
		let titleStopHandlers = [];
		function stopTitleFlash() {
			if (titleTimer !== undefined) clearInterval(titleTimer);
			titleTimer = undefined;
			for (const off of titleStopHandlers) {
				try {
					off();
				} catch {}
			}
			titleStopHandlers = [];
			if (titleBase !== undefined && hasDocument) {
				try {
					document.title = titleBase;
				} catch {}
			}
			titleBase = undefined;
		}
		function flashTitle(message) {
			if (!hasDocument) return;
			stopTitleFlash();
			titleBase = document.title;
			let on = false;
			titleTimer = setInterval(() => {
				on = !on;
				document.title = on ? `🔔 ${message}` : titleBase;
			}, 1000);
			const onActive = () => {
				if (document.hasFocus()) stopTitleFlash();
			};
			document.addEventListener("visibilitychange", onActive);
			window.addEventListener("focus", onActive);
			titleStopHandlers = [
				() => document.removeEventListener("visibilitychange", onActive),
				() => window.removeEventListener("focus", onActive)
			];
		}

		/** Show one OS-level notification; clicking it focuses the window. */
		function showNotification(title, body, tag) {
			if (!hasNotification || Notification.permission !== "granted") return false;
			try {
				const notification = new Notification(title, { body, tag, silent: false });
				notification.onclick = () => {
					try {
						window.focus();
					} catch {}
					notification.close();
				};
				return true;
			} catch {
				return false;
			}
		}

		/** Combined attention signal for one event. */
		function alertUser(title, body, tag) {
			const delivered = showNotification(title, body, tag);
			chime();
			if (document.hidden) flashTitle(body);
			recordEvent("alert", `${title} — ${body}（通知${delivered ? "已弹" : "未弹（权限未授予）"}）`);
			return delivered;
		}

		/**
		 * Permission onboarding: a dismissible bottom-right banner shown while the
		 * browser permission is undecided. Clicking it requests permission from the
		 * user gesture (browser requirement) and unlocks audio in passing.
		 */
		function mountPermissionBanner() {
			if (!hasNotification || !hasDocument) return;
			if (Notification.permission !== "default") return;
			const container = document.createElement("div");
			container.setAttribute("data-dsh-web-notify", "banner");
			container.style.cssText = [
				"position:fixed",
				"right:16px",
				"bottom:16px",
				"z-index:2147483647",
				"max-width:320px",
				"padding:12px 14px",
				"border-radius:10px",
				"background:#1f2329",
				"color:#e8eaed",
				"font:13px/1.5 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'PingFang SC','Microsoft YaHei',sans-serif",
				"box-shadow:0 8px 24px rgba(0,0,0,.35)",
				"display:flex",
				"flex-direction:column",
				"gap:8px"
			].join(";");
			const text = document.createElement("div");
			text.textContent = `${TEXT.bannerTitle} — ${TEXT.bannerBody}`;
			const row = document.createElement("div");
			row.style.cssText = "display:flex;gap:8px;justify-content:flex-end";
			const enable = document.createElement("button");
			enable.textContent = TEXT.bannerAction;
			enable.style.cssText = "padding:4px 14px;border:0;border-radius:6px;background:#4c6ef5;color:#fff;font:inherit;cursor:pointer";
			const dismiss = document.createElement("button");
			dismiss.textContent = TEXT.bannerDismiss;
			dismiss.style.cssText = "padding:4px 14px;border:0;border-radius:6px;background:transparent;color:#9aa0a6;font:inherit;cursor:pointer";
			const remove = () => {
				container.remove();
				document.removeEventListener("visibilitychange", remove);
			};
			enable.onclick = () => {
				audioState();
				Notification.requestPermission().then(() => remove(), () => remove());
			};
			dismiss.onclick = () => remove();
			document.addEventListener("visibilitychange", remove);
			row.append(dismiss, enable);
			container.append(text, row);
			document.body.append(container);
		}

		/**
		 * Diagnostics chip: a small fixed 🔔 button. Clicking it fires a test
		 * notification + chime and logs state, so a missing alert can be told
		 * apart from a permission/system problem in one click.
		 */
		function mountStatusChip() {
			if (!hasDocument) return;
			const chip = document.createElement("button");
			chip.setAttribute("data-dsh-web-notify", "chip");
			chip.textContent = "🔔";
			chip.type = "button";
			chip.style.cssText = [
				"position:fixed",
				"right:12px",
				"bottom:12px",
				"z-index:2147483646",
				"width:26px",
				"height:26px",
				"padding:0",
				"border:0",
				"border-radius:50%",
				"background:rgba(31,35,41,.55)",
				"color:#e8eaed",
				"font-size:13px",
				"line-height:26px",
				"text-align:center",
				"cursor:pointer",
				"opacity:.45",
				"transition:opacity .15s"
			].join(";");
			chip.onmouseenter = () => {
				chip.style.opacity = "1";
			};
			chip.onmouseleave = () => {
				chip.style.opacity = ".45";
			};
			const describe = () => `通知权限：${hasNotification ? Notification.permission : "不支持"}；音频：${audioState()}；近期事件 ${recentEvents.length} 条`;
			chip.title = "DSH 通知自检：点击发送测试通知与提示音";
			chip.onclick = () => {
				const delivered = alertUser(TEXT.testTitle, TEXT.testBody, "dsh-test");
				if (!delivered) recordEvent("test", `测试未弹出系统通知（权限：${hasNotification ? Notification.permission : "不支持"}），提示音应已尝试播放`);
				chip.title = describe();
			};
			document.body.append(chip);
			recordEvent("boot", "插件已加载，自检按钮就绪");
		}

		/**
		 * Install the watcher over uiSession.sessionStatus.
		 * @param ctx - Client root context providing uiSession and sessions.
		 */
		function apply(ctx) {
			const uiSession = ctx.uiSession;
			const sessions = ctx.sessions;

			const rowOf = (sessionId) => {
				try {
					return sessions.list.getSnapshot().byId[sessionId];
				} catch {
					return undefined;
				}
			};
			const titleOf = (sessionId) => rowOf(sessionId)?.displayTitle ?? sessionId;
			const isMainView = (sessionId) => (rowOf(sessionId)?.retainedBy?.mainView ?? 0) > 0;
			const isSubagent = (sessionId) => {
				const row = rowOf(sessionId);
				return row?.origin === "subagent" || row?.parentId !== undefined;
			};
			/**
			 * The user needs an alert when they cannot see the completion themselves:
			 * page in the background, window without focus (visible on a side monitor
			 * while another app is used), or the finished session not being the one
			 * displayed. Only a focused main view stays silent.
			 */
			const isAttended = (sessionId) => !document.hidden && document.hasFocus() && isMainView(sessionId);

			/** Last seen per-session facts used to detect transitions. */
			let last = new Map();
			const baseline = () => {
				last = new Map();
				try {
					for (const [sessionId, row] of uiSession.sessionStatus.getSnapshot()) {
						last.set(sessionId, { running: row.running, pendingInteraction: row.pendingInteraction });
					}
				} catch {}
			};

			const check = () => {
				let snapshot;
				try {
					snapshot = uiSession.sessionStatus.getSnapshot();
				} catch {
					return;
				}
				const seen = new Set();
				for (const [sessionId, row] of snapshot) {
					seen.add(sessionId);
					const previous = last.get(sessionId) ?? { running: row.running, pendingInteraction: undefined };
					if (!isSubagent(sessionId)) {
						const background = !isAttended(sessionId);
						// A question, plan review, or approval request appeared.
						if (previous.pendingInteraction === undefined && row.pendingInteraction !== undefined) {
							const detail = describeInteraction(row.pendingInteraction);
							if (detail !== null && background) {
								alertUser(`${TEXT.questionTitle}：${titleOf(sessionId)}`, detail, `dsh-question-${sessionId}`);
							}
						}
						// The visible turn finished.
						if (previous.running === true && row.running === false) {
							if (background || row.completionUnread === true) {
								alertUser(`${TEXT.doneTitle}：${titleOf(sessionId)}`, TEXT.doneBody, `dsh-done-${sessionId}`);
							}
						}
					}
					last.set(sessionId, { running: row.running, pendingInteraction: row.pendingInteraction });
				}
				for (const sessionId of last.keys()) {
					if (!seen.has(sessionId)) last.delete(sessionId);
				}
			};

			ctx.effect(() => {
				baseline();
				const dispose = uiSession.sessionStatus.subscribe(check);
				const ready = () => {
					mountPermissionBanner();
					mountStatusChip();
					audioState();
				};
				if (hasDocument && document.readyState === "loading") {
					document.addEventListener("DOMContentLoaded", ready, { once: true });
				} else {
					ready();
				}
				return () => {
					dispose();
					stopTitleFlash();
				};
			}, "dsh-web-notify: session status attention alerts");
		}

		exports.apply = apply;
		exports.inject = inject;
		exports.name = "dsh-web-notify";
		return module.exports;
	}
});
