delete window.$;
(async () => {
	let wpRequire = webpackChunkdiscord_app.push([[Symbol()], {}, r => r]);
	webpackChunkdiscord_app.pop();

	const modules = Object.values(wpRequire.c);

	// ─── Module finders (ported from working orbs-2.js) ─────────────────────────

	// Find a Flux store by its constructor's displayName (most reliable)
	const findStore = (storeName) => {
		for (const m of modules) {
			try {
				const exp = m?.exports;
				if (!exp || typeof exp !== 'object') continue;
				for (const key of Object.keys(exp)) {
					const prop = exp[key];
					if (prop && typeof prop === 'object'
						&& prop.__proto__?.constructor?.displayName === storeName) {
						return prop;
					}
				}
			} catch {}
		}
		return null;
	};

	// Find FluxDispatcher by its unique _subscriptions property
	const findDispatcher = () => {
		for (const m of modules) {
			try {
				const exp = m?.exports;
				if (!exp || typeof exp !== 'object') continue;
				for (const key of Object.keys(exp)) {
					const prop = exp[key];
					if (prop && prop._subscriptions
						&& typeof prop.subscribe === 'function'
						&& typeof prop.dispatch === 'function'
						&& typeof prop.__proto__?.flushWaitQueue === 'function') {
						return prop;
					}
				}
			} catch {}
		}
		return null;
	};

	// Find the real HTTP API module: has .get, .post, .del (NOT .delete) and no _dispatcher
	const findAPI = () => {
		for (const m of modules) {
			try {
				const exp = m?.exports;
				if (!exp || typeof exp !== 'object') continue;
				for (const key of Object.keys(exp)) {
					const prop = exp[key];
					if (prop
						&& typeof prop.get === 'function'
						&& typeof prop.post === 'function'
						&& typeof prop.del === 'function'
						&& !prop._dispatcher) {
						return prop;
					}
				}
			} catch {}
		}
		return null;
	};

	// Fallback: find by method name on export or prototype
	const getCandidate = (pred) => modules.find(pred);
	const getExport = (obj, path) => path.split('.').reduce((acc, key) => acc?.[key], obj);

	// ─── Resolve modules ─────────────────────────────────────────────────────────

	let ApplicationStreamingStore = findStore('ApplicationStreamingStore');
	let RunningGameStore          = findStore('RunningGameStore');
	let QuestsStore               = findStore('QuestStore') || findStore('QuestsStore');
	let ChannelStore              = findStore('ChannelStore');
	let GuildChannelStore         = findStore('GuildChannelStore');
	let FluxDispatcher            = findDispatcher();
	let api                       = findAPI();

	// Hard-coded fallbacks (from known minified export keys across Discord versions)
	if (!ApplicationStreamingStore) {
		ApplicationStreamingStore =
			getExport(getCandidate(x => x?.exports?.Z?.__proto__?.getStreamerActiveStreamMetadata), 'exports.Z') ||
			getExport(getCandidate(x => x?.exports?.A?.__proto__?.getStreamerActiveStreamMetadata), 'exports.A');
	}
	if (!RunningGameStore) {
		RunningGameStore =
			getExport(getCandidate(x => x?.exports?.ZP?.getRunningGames), 'exports.ZP') ||
			getExport(getCandidate(x => x?.exports?.Ay?.getRunningGames), 'exports.Ay');
	}
	if (!QuestsStore) {
		QuestsStore =
			getExport(getCandidate(x => x?.exports?.Z?.__proto__?.getQuest), 'exports.Z') ||
			getExport(getCandidate(x => x?.exports?.A?.__proto__?.getQuest), 'exports.A');
	}
	if (!ChannelStore) {
		ChannelStore =
			getExport(getCandidate(x => x?.exports?.Z?.__proto__?.getAllThreadsForParent), 'exports.Z') ||
			getExport(getCandidate(x => x?.exports?.A?.__proto__?.getAllThreadsForParent), 'exports.A');
	}
	if (!GuildChannelStore) {
		GuildChannelStore =
			getExport(getCandidate(x => x?.exports?.ZP?.getSFWDefaultChannel), 'exports.ZP') ||
			getExport(getCandidate(x => x?.exports?.Ay?.getSFWDefaultChannel), 'exports.Ay');
	}
	if (!FluxDispatcher) {
		FluxDispatcher =
			getExport(getCandidate(x => x?.exports?.Z?.__proto__?.flushWaitQueue), 'exports.Z') ||
			getExport(getCandidate(x => x?.exports?.h?.__proto__?.flushWaitQueue), 'exports.h');
	}
	if (!api) {
		api =
			getExport(getCandidate(x => x?.exports?.tn?.get), 'exports.tn') ||
			getExport(getCandidate(x => x?.exports?.Bo?.get), 'exports.Bo');
	}

	console.log('[ORBS] Module resolution:', {
		ApplicationStreamingStore: !!ApplicationStreamingStore,
		RunningGameStore:          !!RunningGameStore,
		QuestsStore:               !!QuestsStore,
		ChannelStore:              !!ChannelStore,
		GuildChannelStore:         !!GuildChannelStore,
		FluxDispatcher:            !!FluxDispatcher,
		api:                       !!api,
	});

	if (!ApplicationStreamingStore || !RunningGameStore || !QuestsStore || !ChannelStore || !GuildChannelStore || !FluxDispatcher || !api) {
		console.error('[ORBS] Failed to find all required Discord modules!');
		throw new Error('Discord modules could not be resolved.');
	}

	// ─── Quest discovery ─────────────────────────────────────────────────────────

	const supportedTasks = ["WATCH_VIDEO", "PLAY_ON_DESKTOP", "STREAM_ON_DESKTOP", "PLAY_ACTIVITY", "WATCH_VIDEO_ON_MOBILE"];
	const isApp = typeof DiscordNative !== "undefined";

	// Get all quests from the store (Map → array)
	const allQuests = [...QuestsStore.quests.values()];
	console.log(`[ORBS] Total quests in store: ${allQuests.length}`);

	// Filter for enrolled, uncompleted, unexpired quests with a supported task type
	let quests = allQuests.filter(x =>
		x.userStatus?.enrolledAt &&
		!x.userStatus?.completedAt &&
		new Date(x.config.expiresAt).getTime() > Date.now() &&
		supportedTasks.find(y => Object.keys((x.config.taskConfig ?? x.config.taskConfigV2).tasks).includes(y))
	);

	console.log(`[ORBS] Uncompleted quests found: ${quests.length}`);

	if (quests.length === 0) {
		console.log("[ORBS] You don't have any uncompleted quests!");
		return;
	}

	console.log(`[ORBS] Starting auto-completion of ${quests.length} quest(s)...`);

	// ─── Quest processing loop ───────────────────────────────────────────────────

	let questIndex = 0;

	const doJob = function () {
		const quest = quests[questIndex++];
		if (!quest) {
			console.log('[ORBS] All quests completed!');
			return;
		}

		const pid           = Math.floor(Math.random() * 30000) + 1000;
		const questName     = quest.config.messages.questName;
		const taskConfig    = quest.config.taskConfig ?? quest.config.taskConfigV2;
		const taskName      = supportedTasks.find(x => taskConfig.tasks[x] != null);
		const secondsNeeded = taskConfig.tasks[taskName].target;
		let   secondsDone   = quest.userStatus?.progress?.[taskName]?.value ?? 0;
		const v2App         = taskConfig.tasks[taskName]?.applications?.[0];
		const applicationId = quest.config.application?.id ?? v2App?.id;
		const applicationName = quest.config.application?.name ?? v2App?.name ?? questName;

		console.log(`\n[ORBS] ── Quest ${questIndex}/${quests.length}: "${questName}" (${taskName}) | appId: ${applicationId ?? 'N/A'} ──`);

		// ── WATCH_VIDEO / WATCH_VIDEO_ON_MOBILE ──────────────────────────────────
		if (taskName === "WATCH_VIDEO" || taskName === "WATCH_VIDEO_ON_MOBILE") {
			const maxFuture = 10, speed = 7, interval = 1;
			const enrolledAt = new Date(quest.userStatus.enrolledAt).getTime();
			let completed = false;

			const fn = async () => {
				while (true) {
					const maxAllowed = Math.floor((Date.now() - enrolledAt) / 1000) + maxFuture;
					const diff       = maxAllowed - secondsDone;
					const timestamp  = secondsDone + speed;
					if (diff >= speed) {
						const res = await api.post({
							url:  `/quests/${quest.id}/video-progress`,
							body: { timestamp: Math.min(secondsNeeded, timestamp + Math.random()) },
						});
						completed  = res.body.completed_at != null;
						secondsDone = Math.min(secondsNeeded, timestamp);
					}
					if (timestamp >= secondsNeeded) break;
					await new Promise(r => setTimeout(r, interval * 1000));
				}
				if (!completed) {
					await api.post({ url: `/quests/${quest.id}/video-progress`, body: { timestamp: secondsNeeded } });
				}
				console.log(`[ORBS] Quest "${questName}" completed!`);
				doJob();
			};

			fn();
			console.log(`[ORBS] Spoofing video for "${questName}"...`);

		// ── PLAY_ON_DESKTOP ───────────────────────────────────────────────────────
		} else if (taskName === "PLAY_ON_DESKTOP") {
			if (!isApp) {
				console.log('[ORBS] PLAY_ON_DESKTOP requires the Discord desktop app. Skipping:', questName);
				doJob();
			} else if (!applicationId) {
				console.log(`[ORBS] Skipping "${questName}" – no applicationId found.`);
				doJob();
			} else {
				api.get({ url: `/applications/public?application_ids=${applicationId}` }).then(res => {
					const appData = res.body[0];
					if (!appData) {
						console.log(`[ORBS] Skipping "${questName}" – application data not returned by API.`);
						doJob();
						return;
					}
					const win32Exe = appData.executables?.find(x => x.os === "win32");
					const exeName  = win32Exe ? win32Exe.name.replace(">", "") : `${appData.name}.exe`;

					const fakeGame = {
						cmdLine:     `C:\\Program Files\\${appData.name}\\${exeName}`,
						exeName,
						exePath:     `c:/program files/${appData.name.toLowerCase()}/${exeName}`,
						hidden:      false,
						isLauncher:  false,
						id:          applicationId,
						name:        appData.name,
						pid,
						pidPath:     [pid],
						processName: appData.name,
						start:       Date.now(),
					};

					const realGames          = RunningGameStore.getRunningGames();
					const fakeGames          = [fakeGame];
					const realGetRunningGames = RunningGameStore.getRunningGames;
					const realGetGameForPID   = RunningGameStore.getGameForPID;

					RunningGameStore.getRunningGames = () => fakeGames;
					RunningGameStore.getGameForPID   = (p) => fakeGames.find(x => x.pid === p);
					FluxDispatcher.dispatch({ type: "RUNNING_GAMES_CHANGE", removed: realGames, added: [fakeGame], games: fakeGames });

					const fn = data => {
						const progress = quest.config.configVersion === 1
							? data.userStatus.streamProgressSeconds
							: Math.floor(data.userStatus.progress.PLAY_ON_DESKTOP.value);
						console.log(`[ORBS] Quest progress: ${progress}/${secondsNeeded}`);

						if (progress >= secondsNeeded) {
							console.log(`[ORBS] Quest "${questName}" completed!`);
							RunningGameStore.getRunningGames = realGetRunningGames;
							RunningGameStore.getGameForPID   = realGetGameForPID;
							FluxDispatcher.dispatch({ type: "RUNNING_GAMES_CHANGE", removed: [fakeGame], added: [], games: [] });
							FluxDispatcher.unsubscribe("QUESTS_SEND_HEARTBEAT_SUCCESS", fn);
							doJob();
						}
					};

					FluxDispatcher.subscribe("QUESTS_SEND_HEARTBEAT_SUCCESS", fn);
					console.log(`[ORBS] Spoofed game to "${applicationName}". Wait ${Math.ceil((secondsNeeded - secondsDone) / 60)} more minute(s).`);
				}).catch(err => {
					console.error(`[ORBS] Failed to fetch app data for "${questName}":`, err);
					doJob();
				});
			}

		// ── STREAM_ON_DESKTOP ─────────────────────────────────────────────────────
		} else if (taskName === "STREAM_ON_DESKTOP") {
			if (!isApp) {
				console.log('[ORBS] STREAM_ON_DESKTOP requires the Discord desktop app. Skipping:', questName);
				doJob();
			} else if (!applicationId) {
				console.log(`[ORBS] Skipping "${questName}" – no applicationId found.`);
				doJob();
			} else {
				const realFunc = ApplicationStreamingStore.getStreamerActiveStreamMetadata;
				ApplicationStreamingStore.getStreamerActiveStreamMetadata = () => ({ id: applicationId, pid, sourceName: null });

				const fn = data => {
					const progress = quest.config.configVersion === 1
						? data.userStatus.streamProgressSeconds
						: Math.floor(data.userStatus.progress.STREAM_ON_DESKTOP.value);
					console.log(`[ORBS] Quest progress: ${progress}/${secondsNeeded}`);

					if (progress >= secondsNeeded) {
						console.log(`[ORBS] Quest "${questName}" completed!`);
						ApplicationStreamingStore.getStreamerActiveStreamMetadata = realFunc;
						FluxDispatcher.unsubscribe("QUESTS_SEND_HEARTBEAT_SUCCESS", fn);
						doJob();
					}
				};

				FluxDispatcher.subscribe("QUESTS_SEND_HEARTBEAT_SUCCESS", fn);
				console.log(`[ORBS] Spoofed stream to "${applicationName}". Stream any window in a VC for ${Math.ceil((secondsNeeded - secondsDone) / 60)} more minute(s).`);
				console.log('[ORBS] You need at least 1 other person in the VC!');
			}

		// ── PLAY_ACTIVITY ─────────────────────────────────────────────────────────
		} else if (taskName === "PLAY_ACTIVITY") {
			const channelId = ChannelStore.getSortedPrivateChannels()[0]?.id
				?? Object.values(GuildChannelStore.getAllGuilds()).find(x => x != null && x.VOCAL?.length > 0)?.VOCAL?.[0]?.channel?.id;
			const streamKey = `call:${channelId}:1`;

			const fn = async () => {
				console.log(`[ORBS] Completing PLAY_ACTIVITY quest: "${questName}"`);

				while (true) {
					const res      = await api.post({ url: `/quests/${quest.id}/heartbeat`, body: { stream_key: streamKey, terminal: false } });
					const progress = res.body.progress.PLAY_ACTIVITY.value;
					console.log(`[ORBS] Quest progress: ${progress}/${secondsNeeded}`);

					await new Promise(r => setTimeout(r, 20 * 1000));

					if (progress >= secondsNeeded) {
						await api.post({ url: `/quests/${quest.id}/heartbeat`, body: { stream_key: streamKey, terminal: true } });
						break;
					}
				}

				console.log(`[ORBS] Quest "${questName}" completed!`);
				doJob();
			};

			fn();
		}
	};

	doJob();
})();
