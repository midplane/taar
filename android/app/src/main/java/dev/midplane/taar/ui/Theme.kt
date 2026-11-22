package dev.midplane.taar.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

// Same tokens as relay/public/style.css.
private val Light = lightColorScheme(
    primary = Color(0xFFB4532A),
    onPrimary = Color.White,
    primaryContainer = Color(0xFFF8ECE5),
    onPrimaryContainer = Color(0xFF8F3F1D),
    secondaryContainer = Color(0xFFF8ECE5),
    onSecondaryContainer = Color(0xFF8F3F1D),
    background = Color(0xFFF6F7F9),
    onBackground = Color(0xFF15181E),
    surface = Color(0xFFF6F7F9),
    onSurface = Color(0xFF15181E),
    surfaceContainerLowest = Color.White,
    surfaceContainerLow = Color.White,
    surfaceContainer = Color.White,
    surfaceContainerHigh = Color(0xFFF0F1F4),
    onSurfaceVariant = Color(0xFF5D6572),
    outline = Color(0xFFC9CED6),
    outlineVariant = Color(0xFFE3E6EB),
    error = Color(0xFFB42318),
)

private val Dark = darkColorScheme(
    primary = Color(0xFFE8906A),
    onPrimary = Color(0xFF2A140A),
    primaryContainer = Color(0xFF3A241B),
    onPrimaryContainer = Color(0xFFF3B79A),
    secondaryContainer = Color(0xFF3A241B),
    onSecondaryContainer = Color(0xFFF3B79A),
    background = Color(0xFF0F1115),
    onBackground = Color(0xFFECEEF2),
    surface = Color(0xFF0F1115),
    onSurface = Color(0xFFECEEF2),
    surfaceContainerLowest = Color(0xFF171A20),
    surfaceContainerLow = Color(0xFF171A20),
    surfaceContainer = Color(0xFF171A20),
    surfaceContainerHigh = Color(0xFF1E222A),
    onSurfaceVariant = Color(0xFF9AA3B2),
    outline = Color(0xFF3A404B),
    outlineVariant = Color(0xFF2A2F38),
    error = Color(0xFFFF7B72),
)

data class Badge(val bg: Color, val fg: Color)

@Composable
fun badgeFor(kind: String): Badge {
    val dark = isSystemInDarkTheme()
    return when (kind) {
        "delivery" -> if (dark) Badge(Color(0xFF1D2740), Color(0xFFA9C1FF)) else Badge(Color(0xFFEAF0FB), Color(0xFF2B4C9B))
        "ride" -> if (dark) Badge(Color(0xFF17302A), Color(0xFF8FDCB6)) else Badge(Color(0xFFE5F4EC), Color(0xFF126340))
        else -> if (dark) Badge(Color(0xFF3A241B), Color(0xFFF3B79A)) else Badge(Color(0xFFF8ECE5), Color(0xFF8F3F1D))
    }
}

@Composable
fun TaarTheme(content: @Composable () -> Unit) {
    MaterialTheme(colorScheme = if (isSystemInDarkTheme()) Dark else Light, content = content)
}

/** The Taar mark: two cups joined by a wire (relay/public/mark.svg). */
@Composable
fun Mark(size: Dp = 28.dp) {
    Canvas(Modifier.size(size)) {
        val u = this.size.width / 32f
        val wire = Color(0xFFFFF4EC)
        drawRoundRect(Color(0xFFB4532A), cornerRadius = CornerRadius(8 * u))
        val p = Path().apply {
            moveTo(7.5f * u, 16 * u)
            quadraticTo(16 * u, 21.5f * u, 24.5f * u, 16 * u)
        }
        drawPath(p, wire, style = Stroke(width = 2.2f * u, cap = StrokeCap.Round))
        drawCircle(wire, 3.4f * u, Offset(7.5f * u, 16 * u))
        drawCircle(wire, 3.4f * u, Offset(24.5f * u, 16 * u))
    }
}

val CardShape = RoundedCornerShape(14.dp)
