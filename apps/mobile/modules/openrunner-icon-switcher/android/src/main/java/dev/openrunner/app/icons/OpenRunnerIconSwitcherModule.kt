package dev.openrunner.app.icons

import android.content.ComponentName
import android.content.pm.PackageManager
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class OpenRunnerIconSwitcherModule : Module() {
  companion object {
    private const val DEFAULT_ICON_ID = "r6"
    private val ICON_ALIASES = linkedMapOf(
      "r6" to ".MainActivityAliasR6",
      "r5" to ".MainActivityAliasR5",
      "t4" to ".MainActivityAliasT4",
      "t4d" to ".MainActivityAliasT4D",
    )
  }

  private fun isAliasEffectivelyEnabled(
    pm: PackageManager,
    pkg: String,
    iconId: String,
    aliasSuffix: String,
  ): Boolean {
    val state = pm.getComponentEnabledSetting(ComponentName(pkg, "$pkg$aliasSuffix"))
    return when (state) {
      PackageManager.COMPONENT_ENABLED_STATE_ENABLED -> true
      PackageManager.COMPONENT_ENABLED_STATE_DISABLED -> false
      else -> iconId == DEFAULT_ICON_ID
    }
  }

  override fun definition() = ModuleDefinition {
    Name("OpenRunnerIconSwitcher")

    AsyncFunction("getCurrentIconAsync") {
      val context = appContext.reactContext
        ?: throw IllegalStateException("React context unavailable")
      val pm = context.packageManager
      val pkg = context.packageName

      for ((iconId, aliasSuffix) in ICON_ALIASES) {
        if (isAliasEffectivelyEnabled(pm, pkg, iconId, aliasSuffix)) {
          return@AsyncFunction iconId
        }
      }
      return@AsyncFunction DEFAULT_ICON_ID
    }

    AsyncFunction("setIconAsync") { iconIdRaw: String ->
      val iconId = iconIdRaw.trim().lowercase()
      val targetAlias = ICON_ALIASES[iconId]
        ?: throw IllegalArgumentException("Unsupported app icon id: $iconIdRaw")

      val context = appContext.reactContext
        ?: throw IllegalStateException("React context unavailable")
      val pm = context.packageManager
      val pkg = context.packageName

      // Short-circuit if the requested alias is already the sole active launcher icon.
      val alreadyTarget = isAliasEffectivelyEnabled(pm, pkg, iconId, targetAlias) &&
        ICON_ALIASES.all { (otherId, otherAlias) ->
          otherId == iconId || !isAliasEffectivelyEnabled(pm, pkg, otherId, otherAlias)
        }
      if (alreadyTarget) {
        return@AsyncFunction iconId
      }

      // 1. Enable the target alias FIRST with DONT_KILL_APP so the launcher never sees zero launcher entries.
      val targetComponent = ComponentName(pkg, "$pkg$targetAlias")
      pm.setComponentEnabledSetting(
        targetComponent,
        PackageManager.COMPONENT_ENABLED_STATE_ENABLED,
        PackageManager.DONT_KILL_APP,
      )

      // 2. Disable all sibling aliases.
      for ((otherId, otherAlias) in ICON_ALIASES) {
        if (otherId == iconId) continue
        val otherComponent = ComponentName(pkg, "$pkg$otherAlias")
        pm.setComponentEnabledSetting(
          otherComponent,
          PackageManager.COMPONENT_ENABLED_STATE_DISABLED,
          PackageManager.DONT_KILL_APP,
        )
      }

      return@AsyncFunction iconId
    }
  }
}
