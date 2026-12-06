<script lang="ts">
	import {setIcon} from "obsidian";
	import type {FulcrumHost} from "../fulcrum/pluginBridge";
	import {settingsRevision} from "../fulcrum/stores";
	import {fetchOpenMeteoWeather, type WeatherForecast} from "../fulcrum/today/weather";
	import {weatherLucideIcon} from "../fulcrum/today/weatherParse";

	export let plugin: FulcrumHost;

	let weather: WeatherForecast | null = null;
	let loadId = 0;

	function takeLoadId(): number {
		loadId += 1;
		return loadId;
	}

	async function refreshWeather(): Promise<void> {
		const q = plugin.settings.todayWeatherLocation.trim();
		if (!q) {
			weather = null;
			return;
		}
		const id = takeLoadId();
		try {
			const next = await fetchOpenMeteoWeather(q, plugin.settings.todayWeatherUnits);
			if (id !== loadId) return;
			weather = next;
		} catch (e) {
			console.error(e);
			if (id !== loadId) return;
			weather = null;
		}
	}

	$: sRev = $settingsRevision;
	$: {
		void sRev;
		void plugin.settings.todayWeatherLocation;
		void plugin.settings.todayWeatherUnits;
		void refreshWeather();
	}

	function bindWeatherIcon(node: HTMLElement, code: number) {
		setIcon(node, weatherLucideIcon(code));
		return {
			update(next: number) {
				setIcon(node, weatherLucideIcon(next));
			},
			destroy() {
				node.empty();
			},
		};
	}
</script>

{#if plugin.settings.todayWeatherLocation.trim() && weather}
	<div class="fulcrum-today__weather fulcrum-today__weather--header">
		<div class="fulcrum-today__weather-days">
			{#each weather.days as day (day.iso)}
				<div class="fulcrum-today__weather-day">
					<span class="fulcrum-today__weather-wd">{day.weekday}</span>
					<span class="fulcrum-today__weather-dicon" use:bindWeatherIcon={day.code}></span>
					<span class="fulcrum-today__weather-hi">{day.high}°</span>
				</div>
			{/each}
		</div>
		<div class="fulcrum-today__weather-now">
			<span class="fulcrum-today__weather-icon" use:bindWeatherIcon={weather.currentCode}></span>
			<span class="fulcrum-today__weather-temp">{weather.currentTemp}°</span>
			<span class="fulcrum-today__weather-place">{weather.locationLabel}</span>
		</div>
	</div>
{/if}
